import { Redis } from '@upstash/redis';

// ─────────────────────────────────────────────────────────────────────────────
// Server-side ingestion cache (Upstash Redis, REST — works on Vercel edge/node)
//
// WHY: every /api/events request used to hit Ticketmaster / Claude web-search /
// Overpass LIVE, per user, per category, per page. That's slow (web search alone
// is ~10-20s), expensive (AI credits on every scroll), and rate-limited. With
// this layer, the first request for a city+category computes the result and the
// next thousand users read it from Redis in ~10ms. A cron job (see
// /api/cron/warm) pre-computes popular cities so even the first user is instant.
//
// Gracefully NO-OPS when Upstash env vars are absent — the app then behaves
// exactly as before (compute live every time). Nothing breaks without the keys.
// ─────────────────────────────────────────────────────────────────────────────

// Prefer the Vercel Storage (Upstash) integration vars (KV_REST_API_*) since
// that's what the dashboard "Connect Store" flow populates; fall back to
// manually-set UPSTASH_* vars. Only the first non-empty https URL is used.
function firstValid(...candidates: (string | undefined)[]): string {
  for (const c of candidates) { if (c && c.startsWith('https://')) return c; }
  return '';
}
const url   = firstValid(process.env.KV_REST_API_URL,   process.env.UPSTASH_REDIS_REST_URL);
const token = (url === process.env.KV_REST_API_URL)
  ? (process.env.KV_REST_API_TOKEN   ?? '')
  : (process.env.UPSTASH_REDIS_REST_TOKEN ?? '');

// The Upstash REST client requires an https URL and throws synchronously on a
// bad value (e.g. a redis:// connection string). That would crash the build at
// module load, so we validate first and swallow any construction error — the
// app then just runs without a cache instead of failing to deploy.
let redis: Redis | null = null;
try {
  if (url.startsWith('https://') && token) {
    redis = new Redis({ url, token });
  }
} catch {
  redis = null;
}

export const cacheEnabled = redis !== null;

// Round coordinates so nearby users share one cache entry (~1.1km grid).
function gridCoord(n: number): string {
  return n.toFixed(2);
}

export function eventsCacheKey(params: {
  category: string; city: string; lat: number; lng: number;
  page: number; radius: number; source: string;
}): string {
  const { category, city, lat, lng, page, radius, source } = params;
  const c = city.toLowerCase().replace(/\s+/g, '_').slice(0, 40);
  // v2 (2026-11-12): DB pages became double-width raw windows — a v1 page N
  // covers different rows, so the two must never be mixed in one scroll.
  return `nova:events:v2:${source || 'default'}:${category}:${c}:${gridCoord(lat)}:${gridCoord(lng)}:r${radius}:p${page}`;
}

// TTL (seconds) by content type — live events stay fresh, static places last long.
export function cacheTtl(source: string, category: string): number {
  if (source === 'fallback')        return 90;          // low quality — expire fast
  if (category === 'sightseeing')   return 6 * 3600;    // landmarks barely change
  if (['shops', 'venues', 'restaurants', 'hotels', 'rentals', 'outdoors', 'snow'].includes(category)) return 6 * 3600;
  if (source === 'tourism')         return 30 * 60;
  return 5 * 60;                                          // events / music / sports
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  if (!redis) return null;
  try {
    return (await redis.get<T>(key)) ?? null;
  } catch { return null; }
}

export async function cacheSet<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
  if (!redis) return;
  try {
    await redis.set(key, value, { ex: ttlSeconds });
  } catch { /* cache write failures must never break the response */ }
}

// Atomic counter — used for advertiser impression/click analytics (#9).
export async function cacheIncr(key: string, ttlSeconds: number): Promise<number | null> {
  if (!redis) return null;
  try {
    const n = await redis.incr(key);
    if (n === 1) await redis.expire(key, ttlSeconds);
    return n;
  } catch { return null; }
}

// Atomic add — for counters that grow by more than one (e.g. micro-dollars of
// AI spend). The TTL is set on the first write only, like cacheIncr.
export async function cacheIncrBy(key: string, by: number, ttlSeconds: number): Promise<number | null> {
  if (!redis) return null;
  try {
    const n = await redis.incrby(key, Math.round(by));
    if (n === Math.round(by)) await redis.expire(key, ttlSeconds);
    return n;
  } catch { return null; }
}

export async function cacheGetRaw<T>(key: string): Promise<T | null> {
  return cacheGet<T>(key);
}

// ── Hash counters ────────────────────────────────────────────────────────────
// A whole family of counters under ONE key, readable in ONE round trip. The
// demand tracker (src/lib/demand.ts) needs to count thousands of
// (place × category) buckets and then read them all back inside a cron slice
// that is racing a 60-second cap — as separate keys that would be thousands of
// GETs, or a SCAN. As a hash it is a single HGETALL.

/** Increment one field of a hash, setting the hash's TTL on first write. */
export async function cacheHashIncr(key: string, field: string, ttlSeconds: number): Promise<void> {
  if (!redis) return;
  try {
    const n = await redis.hincrby(key, field, 1);
    if (n === 1) await redis.expire(key, ttlSeconds);
  } catch { /* counting must never break a request */ }
}

/** Read every field of a hash as numbers. Empty object when absent or on error. */
export async function cacheHashGetAll(key: string): Promise<Record<string, number>> {
  if (!redis) return {};
  try {
    const raw = await redis.hgetall<Record<string, string | number>>(key);
    if (!raw) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw)) {
      const n = typeof v === 'number' ? v : parseFloat(String(v));
      if (Number.isFinite(n)) out[k] = n;
    }
    return out;
  } catch { return {}; }
}

export async function cacheDelete(key: string): Promise<void> {
  if (!redis) return;
  try { await redis.del(key); } catch { /* ignore */ }
}

// Return every key matching a prefix (SCAN-based, safe on large keyspaces).
// Used by the push digest cron to enumerate stored subscriptions.
export async function cacheScanKeys(prefix: string, max = 5000): Promise<string[]> {
  if (!redis) return [];
  let cursor = '0';
  const out: string[] = [];
  try {
    do {
      const [next, keys] = await redis.scan(cursor, { match: `${prefix}*`, count: 200 });
      cursor = String(next);
      for (const k of keys) { out.push(k); if (out.length >= max) return out; }
    } while (cursor !== '0');
  } catch { /* ignore */ }
  return out;
}

// Delete every key matching a prefix (SCAN-based, safe on large keyspaces).
// Used for admin cleanup, e.g. wiping all sponsored posts.
export async function cacheClearPrefix(prefix: string): Promise<number> {
  if (!redis) return 0;
  let cursor = '0';
  let deleted = 0;
  try {
    do {
      const [next, keys] = await redis.scan(cursor, { match: `${prefix}*`, count: 200 });
      cursor = String(next);
      if (keys.length) { await redis.del(...keys); deleted += keys.length; }
    } while (cursor !== '0');
  } catch { /* ignore */ }
  return deleted;
}
