// Fetching other people's websites, politely and safely.
//
// Politely: says who it is, asks robots.txt first, takes a handful of pages per
// site and never two at once. Safely: these addresses come from the open web, so
// every hop is checked against our own network before it is opened.

import { resolvesToPublicAddress } from '@/lib/publicHost';

export const SCOUT_UA = 'Mozilla/5.0 (compatible; NovaBot/1.0; +https://nova-phi-liart.vercel.app)';
const MAX_BYTES = 2_500_000;
const MAX_HOPS = 4;

export interface Page { url: string; type: string; body: string }

async function readCapped(res: Response, most = MAX_BYTES): Promise<Buffer | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > most) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

/** Old municipal sites are often not UTF-8; read what the page says it is. */
function decode(buf: Buffer, contentType: string): string {
  const head = buf.subarray(0, 2048).toString('latin1');
  const label = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?\s*([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
  try { return new TextDecoder(label).decode(buf); } catch { return buf.toString('utf8'); }
}

/** Follow an address to its answer, checking every hop. Throws when unreachable. */
async function openPublic(address: string, timeoutMs: number, accept: string): Promise<{ url: string; res: Response } | null> {
  const signal = AbortSignal.timeout(timeoutMs);
  let url = address;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const u = new URL(url);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || (u.port && u.port !== '80' && u.port !== '443')) return null;
    if (!(await resolvesToPublicAddress(u.hostname))) return null;
    const res = await fetch(url, { redirect: 'manual', signal, headers: { 'User-Agent': SCOUT_UA, Accept: accept, 'Accept-Language': 'en;q=0.5,*;q=0.8' } });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!next) return { url, res };
    await res.body?.cancel().catch(() => {});
    url = new URL(next, url).toString();
  }
  return null;
}

/** One page, or null for anything that is not a readable public page. */
export async function getPage(address: string, timeoutMs = 9_000, accept = 'text/html,application/xhtml+xml,text/calendar;q=0.9,*/*;q=0.5'): Promise<Page | null> {
  try {
    const got = await openPublic(address, timeoutMs, accept);
    if (!got) return null;
    const type = got.res.headers.get('content-type') ?? '';
    if (!got.res.ok || !/text\/|xml|json|calendar/i.test(type)) { await got.res.body?.cancel().catch(() => {}); return null; }
    const buf = await readCapped(got.res);
    return buf ? { url: got.url, type, body: decode(buf, type) } : null;
  } catch { return null; /* unreachable, slow or broken: the same thing to us */ }
}

const PICTURE_MAX_BYTES = 8_000_000;

/** The picture at this address, or null when there is none. */
export async function getImage(address: string, timeoutMs: number): Promise<Buffer | null> {
  try {
    const got = await openPublic(address, timeoutMs, 'image/avif,image/webp,image/*;q=0.9');
    if (!got) return null;
    if (!got.res.ok || !/^image\//i.test(got.res.headers.get('content-type') ?? '')) { await got.res.body?.cancel().catch(() => {}); return null; }
    return await readCapped(got.res, PICTURE_MAX_BYTES);
  } catch { return null; }
}

// ── robots.txt ───────────────────────────────────────────────────────────────

export type Robots = (path: string) => boolean;

/** The rules that apply to us: our own section if there is one, else `*`. */
export function parseRobots(text: string): Robots {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let open = false;
  for (const raw of text.split(/\r?\n/).slice(0, 2000)) {
    const m = /^\s*(user-agent|allow|disallow)\s*:\s*([^#]*)/i.exec(raw);
    if (!m) continue;
    const key = m[1].toLowerCase(), value = m[2].trim();
    if (key === 'user-agent') {
      if (!open) groups.push({ agents: [], rules: [] });
      groups[groups.length - 1].agents.push(value.toLowerCase());
      open = true;
    } else if (groups.length) {
      open = false;
      if (value) groups[groups.length - 1].rules.push({ allow: key === 'allow', path: value });
    }
  }
  const own = groups.filter(g => g.agents.some(a => a.includes('novabot')));
  const rules = (own.length ? own : groups.filter(g => g.agents.includes('*'))).flatMap(g => g.rules)
    .map(r => ({ ...r, re: new RegExp('^' + r.path.split('*').map(p => p.replace(/[.+?^{}()|[\]\\]/g, '\\$&')).join('.*').replace(/\$(?!$)/g, '\\$')) }));
  return path => {
    // The longest matching rule decides; a tie goes to "allowed".
    let best: { allow: boolean; path: string } | null = null;
    for (const r of rules) {
      if (!r.re.test(path)) continue;
      if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
    }
    return best ? best.allow : true;
  };
}

export async function getRobots(origin: string): Promise<Robots> {
  const page = await getPage(`${origin}/robots.txt`, 4_000, 'text/plain');
  return page && !/<html/i.test(page.body.slice(0, 500)) ? parseRobots(page.body) : () => true;
}
