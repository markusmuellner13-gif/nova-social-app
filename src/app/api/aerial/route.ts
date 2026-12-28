import { NextRequest, NextResponse } from 'next/server';
import sharp from 'sharp';
import { providersAt, type AerialProvider } from '@/lib/aerial/providers';
import labels from '@/lib/aerial/labels.json';
import { cacheIncr } from '@/lib/serverCache';

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/aerial?lat=&lng=&z=   — the real place, from above.
//
// Cuts a 4:5 picture out of official aerial photography, centred on the place.
// See src/lib/aerial/providers.ts for which services and why. The outgoing
// addresses are built only from that fixed list and three checked numbers, so
// nobody can point this route at anything else.
//
// The boxes in the provider list are coarse, and services answer with a blank
// tile just past their border. So the pixels are checked, and the next service
// is tried — a white card is worse than the designed cover the client falls
// back to on a 404.
// ─────────────────────────────────────────────────────────────────────────────

export const runtime = 'nodejs';
export const maxDuration = 30;

const W = 800, H = 1000, TILE = 256;
const TILE_TIMEOUT_MS = 7_000;
const ZOOMS = new Set([15, 16, 18]);
const RENDERS_PER_IP_PER_MIN = 60;
const RENDERS_PER_DAY = 30_000;
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; NovaBot/1.0; +https://nova-phi-liart.vercel.app)' };

const MONTH = 30 * 24 * 60 * 60;

function miss(status: number, reason: string, ttl: number) {
  return new NextResponse(reason, {
    status,
    headers: { 'Content-Type': 'text/plain', 'Cache-Control': ttl ? `public, max-age=${ttl}, s-maxage=${ttl}` : 'no-store' },
  });
}

async function get(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(TILE_TIMEOUT_MS) });
    if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch { return null; }
}

function worldPixel(lat: number, lng: number, z: number): [number, number] {
  const n = 2 ** z * TILE, r = lat * Math.PI / 180;
  return [(lng + 180) / 360 * n, (1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * n];
}

/** Stitch the tiles that cover the frame. */
async function fromTiles(p: AerialProvider, lat: number, lng: number, zoom: number): Promise<Buffer | null> {
  // Where a service stops short of the wanted zoom, take a smaller cut-out at
  // its deepest level and enlarge it a little.
  const z = Math.min(zoom, p.maxZoom);
  const shrink = 2 ** Math.min(1, zoom - z);
  const w = Math.round(W / shrink), h = Math.round(H / shrink);
  const [cx, cy] = worldPixel(lat, lng, z);
  const left = Math.round(cx - w / 2), top = Math.round(cy - h / 2);
  const jobs: Promise<{ input: Buffer; left: number; top: number } | null>[] = [];
  for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + h - 1) / TILE); ty++) {
    for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + w - 1) / TILE); tx++) {
      const url = p.url.replace('{z}', String(z)).replace('{x}', String(tx)).replace('{y}', String(ty));
      jobs.push(get(url).then(async input => {
        if (!input) return null;
        const tile = await sharp(input).resize(TILE, TILE, { fit: 'fill' }).removeAlpha().toBuffer();
        return { input: tile, left: tx * TILE - left, top: ty * TILE - top };
      }).catch(() => null));
    }
  }
  const tiles = (await Promise.all(jobs)).filter((t): t is NonNullable<typeof t> => t !== null);
  if (tiles.length < jobs.length) return null;      // a hole in the picture
  // Compose on whole tiles, then cut: sharp refuses overlays that stick out.
  const minL = Math.min(...tiles.map(t => t.left)), minT = Math.min(...tiles.map(t => t.top));
  const maxR = Math.max(...tiles.map(t => t.left)) + TILE, maxB = Math.max(...tiles.map(t => t.top)) + TILE;
  const sheet = await sharp({ create: { width: maxR - minL, height: maxB - minT, channels: 3, background: '#000' } })
    .composite(tiles.map(t => ({ input: t.input, left: t.left - minL, top: t.top - minT })))
    .jpeg({ quality: 95 }).toBuffer();
  return sharp(sheet).extract({ left: -minL, top: -minT, width: w, height: h }).resize(W, H).jpeg({ quality: 95 }).toBuffer();
}

/** Ask a map server for the whole frame in one picture. */
async function fromWms(p: AerialProvider, lat: number, lng: number, zoom: number): Promise<Buffer | null> {
  const R = 20037508.342789244;
  const x = lng / 180 * R;
  const y = Math.log(Math.tan((90 + lat) * Math.PI / 360)) / Math.PI * R;
  const perPx = 2 * R / (TILE * 2 ** Math.min(zoom, p.maxZoom));
  const bbox = [x - W / 2 * perPx, y - H / 2 * perPx, x + W / 2 * perPx, y + H / 2 * perPx].map(n => n.toFixed(2)).join(',');
  return get(`${p.url}?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1&LAYERS=${encodeURIComponent(p.layer ?? '')}`
    + `&STYLES=&SRS=EPSG:3857&BBOX=${bbox}&WIDTH=${W}&HEIGHT=${H}&FORMAT=image/jpeg`);
}

/**
 * True when the frame is really a photograph: no large flat patch, which is
 * what "outside our area" looks like (white, grey or black depending on the
 * service), and some texture overall.
 */
async function hasGround(img: Buffer): Promise<boolean> {
  const N = 20;
  const { data } = await sharp(img).resize(N, N, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let blank = 0;
  for (let i = 0; i < data.length; i += 3) {
    const lo = Math.min(data[i], data[i + 1], data[i + 2]), hi = Math.max(data[i], data[i + 1], data[i + 2]);
    if (lo >= 250 || hi <= 5) blank++;
  }
  if (blank > N * N * 0.08) return false;
  const { channels } = await sharp(img).stats();
  return channels.slice(0, 3).some(c => c.stdev > 6);
}

/** The credit, bottom right, drawn ahead of time (see scripts/make-aerial-labels.mjs). */
async function creditOverlay(credit: string) {
  const png = (labels as Record<string, string>)[credit];
  if (!png) return [];
  const input = Buffer.from(png, 'base64');
  const { width = 0, height = 0 } = await sharp(input).metadata();
  return [{ input, left: W - width - 14, top: H - height - 14 }];
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const lat = Number(q.get('lat') ?? NaN), lng = Number(q.get('lng') ?? NaN), z = Number(q.get('z') ?? NaN);
  if (![...q.keys()].every(k => k === 'lat' || k === 'lng' || k === 'z')
    || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 85 || Math.abs(lng) > 180 || !ZOOMS.has(z)) {
    return miss(400, 'Bad request', MONTH);
  }
  const providers = providersAt(lat, lng);
  if (providers.length === 0) return miss(404, 'No aerial cover here', MONTH);

  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
  const [mine, all] = await Promise.all([
    cacheIncr(`nova:aerial:ip:${ip}:${Math.floor(Date.now() / 60_000)}`, 120),
    cacheIncr(`nova:aerial:day:${new Date().toISOString().slice(0, 10)}`, 26 * 60 * 60),
  ]);
  if ((mine !== null && mine > RENDERS_PER_IP_PER_MIN) || (all !== null && all > RENDERS_PER_DAY)) {
    return miss(429, 'Too many aerial pictures', 0);
  }

  // Up to four services are close enough to a border to be worth asking.
  for (const p of providers.slice(0, 4)) {
    try {
      const raw = p.kind === 'xyz' ? await fromTiles(p, lat, lng, z) : await fromWms(p, lat, lng, z);
      if (!raw || !(await hasGround(raw))) continue;
      const out = await sharp(raw).resize(W, H).composite(await creditOverlay(p.credit)).webp({ quality: 80 }).toBuffer();
      return new NextResponse(new Uint8Array(out), {
        headers: { 'Content-Type': 'image/webp', 'X-Nova-Aerial': p.id, 'Cache-Control': `public, max-age=604800, s-maxage=${MONTH}, immutable` },
      });
    } catch { /* try the next service */ }
  }
  // Could be a border, could be a service having a bad hour: ask again tomorrow.
  return miss(404, 'No aerial picture', 24 * 60 * 60);
}
