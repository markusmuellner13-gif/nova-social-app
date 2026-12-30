import { after, NextRequest, NextResponse } from 'next/server';
import { countRows, dbReadEnabled, readAllEventPins, readPinsInBox, readPostById } from '@/lib/eventsDb';
import { cacheGet, cacheIncr, cacheSet } from '@/lib/serverCache';
import { isOver, isPinTile, rowToTuple, thinPins, tileBox, type PinTuple } from '@/lib/mapPins';

// ─────────────────────────────────────────────────────────────────────────────
// Pins for the maps, straight from our own events DB (the rows behind the feed).
//
//   GET /api/map              the whole world, thinned out (see lib/mapPins)
//   GET /api/map?z=&x=&y=     everything in one map tile, for a zoomed-in map
//   GET /api/map?id=          the full post behind one pin
//
// All three are the same for every visitor, so the CDN answers nearly all of it.
// ─────────────────────────────────────────────────────────────────────────────

export const maxDuration = 120;

// The anon role has a 3s statement timeout, and while an ingest run is writing a
// query can hit it. That used to hand every visitor in that window an EMPTY globe
// for their whole session. Now: one retry, then the last good set from Redis.
const LAST_GOOD_KEY = 'nova:map:lastgood:v4';
/** Past this many events, fewer pins stand for each area so the globe stays light. */
const BUSY_WORLD = 25_000;
// Long enough to outlast a quiet week; finished events are taken out on the way.
const LAST_GOOD_TTL_S = 7 * 24 * 60 * 60;
const RETRY_DELAY_MS = 400;
const REBUILD_AFTER_MS = 15 * 60_000;
const REBUILD_LOCK = 'nova:map:rebuild';
const TILE_PIN_LIMIT = 2000;
/** From this tile zoom on, places and things to do join the events. */
const PLACES_FROM_TILE = 11;

const NO_STORE = { 'Cache-Control': 'no-store' };
const cached = (s: number, stale: number) => ({ 'Cache-Control': `public, s-maxage=${s}, stale-while-revalidate=${stale}` });

async function withRetry<T>(read: () => Promise<T>): Promise<T> {
  try { return await read(); } catch {
    await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
    return read();
  }
}

const logged = (err: unknown) => console.error(err instanceof Error ? err.message : '[api/map] failed');

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  if (q.has('id')) return onePost(q.get('id') ?? '');
  if (q.has('z')) return oneTile(Number(q.get('z')), Number(q.get('x') ?? NaN), Number(q.get('y') ?? NaN));
  return world();
}

async function onePost(id: string) {
  if (!id || id.length > 300) return NextResponse.json({ error: 'bad id' }, { status: 400, headers: NO_STORE });
  try {
    const post = await withRetry(() => readPostById(id));
    if (!post) return NextResponse.json({ post: null }, { status: 404, headers: NO_STORE });
    // The stored distance is from wherever the crawler searched, not from the
    // reader. The client works out the real one.
    delete post.distanceKm;
    return NextResponse.json({ post }, { headers: cached(900, 3600) });
  } catch (err) {
    logged(err);
    return NextResponse.json({ post: null }, { status: 503, headers: NO_STORE });
  }
}

async function oneTile(z: number, x: number, y: number) {
  if (!isPinTile(z, x, y)) return NextResponse.json({ error: 'bad tile' }, { status: 400, headers: NO_STORE });
  if (!dbReadEnabled) return NextResponse.json({ pins: [] }, { headers: NO_STORE });
  try {
    const rows = await withRetry(() => readPinsInBox(tileBox({ z, x, y }), {
      eventsOnly: z < PLACES_FROM_TILE, limit: TILE_PIN_LIMIT,
    }));
    const pins = rows.filter(r => !isOver(r.event_date_raw)).map(r => rowToTuple(r)).filter((t): t is PinTuple => t !== null);
    return NextResponse.json({ pins }, { headers: cached(900, 3600) });
  } catch (err) {
    // A failure is not an empty area: the client keeps what it has and retries.
    logged(err);
    return NextResponse.json({ error: 'unavailable' }, { status: 503, headers: NO_STORE });
  }
}

interface World { pins: PinTuple[]; count: number; places: number; at: number }

/** Read every event and thin them out. Takes 5–10 s, and more as the app grows. */
async function buildWorld(): Promise<World | null> {
  const placesCount = countRows(true);
  const rows = (await withRetry(readAllEventPins)).filter(r => !isOver(r.event_date_raw));
  if (rows.length === 0) return null;
  const pins = rows.length > BUSY_WORLD ? thinPins(rows, 0.4, 6) : thinPins(rows);
  const body = { pins, count: pins.reduce((n, p) => n + p[6], 0), places: (await placesCount) ?? 0, at: Date.now() };
  await cacheSet(LAST_GOOD_KEY, body, LAST_GOOD_TTL_S);
  return body;
}

async function world() {
  if (!dbReadEnabled) return NextResponse.json({ pins: [], count: 0 }, { headers: NO_STORE });
  // Nobody waits for the rebuild: the last set goes out at once, and a fresh one
  // is made after the response when it is due.
  const last = await cacheGet<World>(LAST_GOOD_KEY).catch(() => null);
  if (last?.pins?.length) {
    const due = Date.now() - last.at > REBUILD_AFTER_MS;
    if (due) {
      after(async () => {
        // One rebuild at a time, however many people are looking.
        if (((await cacheIncr(REBUILD_LOCK, 120)) ?? 1) > 1) return;
        try { await buildWorld(); } catch (err) { logged(err); }
      });
    }
    const pins = last.pins.filter(p => !isOver(p[5]));
    const body = { ...last, pins, count: pins.reduce((n, p) => n + p[6], 0) };
    return NextResponse.json(body, { headers: due ? cached(60, 300) : cached(600, 3600) });
  }
  try {
    const body = await buildWorld();
    if (body) return NextResponse.json(body, { headers: cached(600, 3600) });
  } catch (err) { logged(err); }
  return NextResponse.json({ pins: [], count: 0 }, { headers: NO_STORE });
}
