// Server-only: the app's OWN events database (Supabase Postgres + PostGIS).
//
// Reads use the public anon key (RLS allows public SELECT) and the events_near()
// geo RPC. Writes (ingestion) use the service-role key. Everything no-ops if the
// relevant key is missing, so /api/feed falls back to the live-API path and the
// app keeps working exactly as before.

import { isAdultOnly } from '@/lib/adultOnly';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { cacheIncr } from './serverCache';
import { canonicalCity } from './cityName';
import { sameCityish } from './cityMatch';
import type { ApiPost } from '@/lib/sources/shared';
import { enforceRealImages } from '@/lib/sources/realImage';
import { cleanTitle, titleFromCaption } from './postTitle';
import type { Box, PinRow } from './mapPins';
import { packPost, unpackPost, type StoredPost } from './postStorage';
import { isBareAddress } from './postPhoto';

const url        = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const anonKey    = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

const readClient: SupabaseClient | null  = url && anonKey    ? createClient(url, anonKey, noSession)    : null;
const writeClient: SupabaseClient | null = url && serviceKey ? createClient(url, serviceKey, noSession) : null;

export const dbReadEnabled  = readClient !== null;
export const dbWriteEnabled = writeClient !== null;

// Rows ingested before the stand-in photo sources were removed still carry a
// stock/filler URL in `raw.image`. Cleaning on the way OUT (rather than
// migrating the table) means the fix applies to every stored row immediately,
// including ones a cron re-writes later, and there is no window where the old
// images come back.
function readPosts(data: unknown): ApiPost[] {
  const posts = ((data ?? []) as { raw: StoredPost }[]).filter(r => r.raw).map(r => unpackPost(r.raw))
    .filter(p => !isAdultOnly(p.title, p.organizer));
  return enforceRealImages(posts);
}

// A row ready to upsert. `raw` is the full feed-ready post object the client renders.
export interface EventRow {
  id: string;
  source: string;
  category: string;
  title?: string | null;
  description?: string | null;
  city?: string | null;
  country?: string | null;
  venue?: string | null;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
  start_at?: string | null;     // ISO timestamptz
  end_at?: string | null;
  event_date_raw?: string | null;
  price?: string | null;
  image?: string | null;
  url?: string | null;
  organizer?: string | null;
  is_event?: boolean;
  popularity?: number;
  raw: StoredPost;
  expires_at: string;           // ISO timestamptz — required
}

// Build an EventRow from a feed post object produced by the source modules.
// `country` comes from the ingest work item (the feed payload carries it at the
// top level, individual posts don't), so we can store it on the row for
// country-level fallback queries.
export function postToRow(
  post: ApiPost & { eventDateRaw?: string | null }, source: string, country?: string | null,
  // A museum is still there next month; an undated listing may not be. Places used
  // to get 3 days too, so the catalogue emptied itself between sweeps.
  defaultExpiryDays = post.isEvent === false ? 45 : 3,
): EventRow {
  const now = Date.now();
  const startMs = post.eventDateRaw ? Date.parse(`${post.eventDateRaw}T00:00:00Z`) : NaN;
  // Events expire the day after they happen; the rest after `defaultExpiryDays`.
  const expiresMs = Number.isFinite(startMs)
    ? startMs + 36 * 60 * 60 * 1000
    : now + defaultExpiryDays * 24 * 60 * 60 * 1000;
  return {
    id: post.id,
    source,
    category: post.category,
    // The source's REAL event name. This used to be `caption.split('\n')[0]`,
    // which is why production stored titles like "https://allevents.in/org/…"
    // and "Registration opens 3 weeks before the…" — see src/lib/postTitle.ts.
    // The caption line stays as a fallback for sources that carry no name, but
    // it now goes through cleanTitle so a URL can never be stored as a title.
    title: cleanTitle(post.title, 300) || titleFromCaption(post.caption, 300) || null,
    // The caption lives in `raw`, which is what every reader uses. A second copy
    // here was a sixth of the table.
    description: null,
    // Canonicalised so German/Italian/etc. sources don't create a second row for
    // a city we already have — "Wien" and "Vienna" were two buckets, splitting
    // Vienna's corpus 314/107 and shrinking the feed for whoever landed in the
    // smaller one. See src/lib/cityName.ts.
    city: canonicalCity(post.location?.name?.split(',').slice(-1)[0]),
    country: country ?? null,
    // Like the caption: kept in `raw`, which is all anybody reads. The columns are
    // written as null so that a refreshed row gives its second copy back.
    venue: null,
    lat: post.location?.lat ?? null,
    lng: post.location?.lng ?? null,
    start_at: Number.isFinite(startMs) ? new Date(startMs).toISOString() : null,
    event_date_raw: post.eventDateRaw ?? null,
    price: null,
    image: post.image ?? null,
    url: null,
    organizer: null,
    is_event: post.isEvent ?? true,
    popularity: post.likes ?? 0,
    raw: packPost(post),
    expires_at: new Date(expiresMs).toISOString(),
  };
}

// ── Writing, without betting the whole function on one request ───────────────
//
// Between Sept 8 and 14, ten ingest slices logged `[eventsDb/upsert] Gateway
// Timeout`. It is worth being precise about what that was, because the obvious
// reading is wrong.
//
// MEASURED, from pg_stat_statements (unreset since 2026-06-06, so it covers the
// whole window): the upsert ran 60,334 times with a mean of 32ms and a MAXIMUM
// of 583ms. Not one execution was slow, and a lock wait would have shown up here
// as execution time. So the statement never struggled — the request never
// reached Postgres. It queued in front of it, at PostgREST's connection pool
// (max_connections is 60, and the pool is a slice of that), while dozens of
// ingest slices, background persists and user requests all competed for it, and
// the gateway gave up at 60 seconds.
//
// That is a load problem, and it was made much worse by sheer request volume:
// `purgeExpiredEvents` alone accounts for 23,359 calls — see the note down
// there. It is now ~1/hour rather than one per slice.
//
// The failure mode is what made it serious. The upsert had NO timeout of its
// own, so a queued request held the Vercel function until the platform killed it
// at 60s — and a killed slice returns no `nextOffset`, which stops the whole
// chain and is what sends the "workflow failed" mail. So:
//
//   1. every request is time-boxed, so it can never outlive its caller;
//   2. rows go in chunks, so a stall costs one chunk instead of the batch, and
//      each request holds a pool connection for less time;
//   3. a timed-out chunk is retried once — queueing is transient;
//   4. failures return a count, never throw. Partial progress is real progress.
//
// supabase/migrations/008_events_write_timeouts.sql adds server-side timeouts as
// a backstop. That is insurance, not the fix — the fix is fewer, smaller,
// time-boxed requests.

const UPSERT_CHUNK = 25;          // ~95 KB of JSONB per request at our row size
const UPSERT_TIMEOUT_MS = 12_000; // one chunk, one attempt
const UPSERT_RETRY_WAIT_MS = 400;
export const UPSERT_DEFAULT_BUDGET_MS = 25_000;

function isTransientDbError(message: string): boolean {
  const m = message.toLowerCase();
  return m.includes('timeout') || m.includes('timed out') || m.includes('gateway')
      || m.includes('abort')   || m.includes('lock')      || m.includes('deadlock')
      || m.includes('fetch failed') || m.includes('econnreset');
}

// One chunk, one attempt. Returns null on success, or the failure message.
async function upsertChunk(rows: EventRow[], timeoutMs: number): Promise<string | null> {
  try {
    const { error } = await writeClient!
      .from('events')
      .upsert(rows, { onConflict: 'id' })
      .abortSignal(AbortSignal.timeout(timeoutMs));
    return error ? error.message : null;
  } catch (err) {
    // An aborted request rejects rather than returning an error object.
    return err instanceof Error ? err.message : 'upsert failed';
  }
}

/**
 * Upsert a batch of events (ingestion). Returns how many rows were actually
 * written — which may be fewer than `rows.length` if the budget ran out. Never
 * throws and never runs longer than `budgetMs`.
 */
export function dedupeRowsById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>();
  for (const r of rows) byId.set(r.id, r);
  return byId.size === rows.length ? rows : [...byId.values()];
}

/**
 * A photo, once found, is kept. The same café swept again a week later often
 * arrives without its picture (a budget was used up, a website was slow), and
 * writing that over the stored row threw the picture away again.
 */
async function keepStoredPhotos(rows: EventRow[]): Promise<EventRow[]> {
  const bare = rows.filter(r => !r.image);
  if (!writeClient || bare.length === 0) return rows;
  try {
    const { data, error } = await writeClient
      .from('events').select('id, image, raw').in('id', bare.map(r => r.id)).or('image.neq."",raw->>looked.not.is.null')
      .abortSignal(AbortSignal.timeout(4_000));
    if (error || !data?.length) return rows;
    const had = new Map((data as { id: string; image: string; raw: StoredPost }[]).map(r => [r.id, r]));
    return rows.map(r => {
      const old = r.image ? undefined : had.get(r.id);
      if (!old || old.raw.imageOf) return r;
      // Its page was searched already; without this it would be again, every visit.
      if (!old.image) return { ...r, raw: { ...r.raw, looked: old.raw.looked } };
      return { ...r, image: old.image, raw: { ...r.raw, image: old.image, ...(old.raw.images ? { images: old.raw.images } : {}) } };
    });
  } catch { return rows; }
}

export async function upsertEvents(
  rows: EventRow[],
  opts: { budgetMs?: number; chunk?: number } = {},
): Promise<number> {
  if (!writeClient || rows.length === 0) return 0;
  // Postgres rejects an upsert that touches the same id twice in ONE statement
  // ("ON CONFLICT DO UPDATE command cannot affect row a second time"), and that
  // fails the whole chunk. Crawler ids are content-derived now, so the same
  // event listed on two pages arrives twice — keep the last copy of each.
  rows = dedupeRowsById(rows);

  const deadline = Date.now() + Math.max(1_000, opts.budgetMs ?? UPSERT_DEFAULT_BUDGET_MS);
  const size = opts.chunk ?? UPSERT_CHUNK;
  let written = 0;
  let firstError: string | null = null;
  let ranOutOfTime = false;

  for (let i = 0; i < rows.length; i += size) {
    const remaining = deadline - Date.now();
    // Stop cleanly rather than starting a request there is no time for. The bar
    // is low on purpose: the request below is hard-bounded by `remaining`, so a
    // short attempt either lands or aborts harmlessly — it can no longer run on
    // past the caller. Refusing to try with a second left would just throw away
    // rows we could have written.
    if (remaining < 750) { ranOutOfTime = true; break; }

    const chunk = await keepStoredPhotos(rows.slice(i, i + size));
    let error = await upsertChunk(chunk, Math.min(UPSERT_TIMEOUT_MS, remaining));

    // One retry, and only for the stalls this is here to survive. A constraint
    // violation or a bad payload fails the same way twice.
    if (error && isTransientDbError(error)) {
      const left = deadline - Date.now();
      if (left > UPSERT_RETRY_WAIT_MS + 2_000) {
        await new Promise(r => setTimeout(r, UPSERT_RETRY_WAIT_MS));
        error = await upsertChunk(chunk, Math.min(UPSERT_TIMEOUT_MS, deadline - Date.now()));
      }
    }

    if (error) { firstError ??= error; continue; }
    written += chunk.length;
  }

  // ONE line per failed batch, not one per cause. A batch that both hit an error
  // and then ran out of budget used to log twice, which made a single incident
  // look like two in the error dashboard and doubled the noise.
  if (firstError || (ranOutOfTime && written < rows.length)) {
    const why = firstError ?? 'ran out of budget';
    console.error(`[eventsDb/upsert] ${why} — wrote ${written}/${rows.length} rows`);
  }
  return written;
}

/**
 * The geo query, tried a second time when the database cut it off. The first look
 * at an area nobody opened lately reads it from disk, which can pass the 3-second
 * limit for a big city; what it did read is in memory by then, so the second try
 * takes milliseconds. Without it a visitor was told a full city was empty.
 */
export async function retryOnTimeout<T extends { error: { code?: string; message: string } | null }>(
  run: () => PromiseLike<T>,
): Promise<T> {
  const first = await run();
  return first.error && (first.error.code === '57014' || /statement timeout/i.test(first.error.message)) ? run() : first;
}

/**
 * The stored categories a requested one is answered from. "Restaurants" and "Food"
 * are the same places under two names: the catalogue files nearly all of them as
 * food, so the Restaurants chip found 1 row in Vienna and showed an error whenever
 * the live map service was down.
 */
export function storedCategories(category: string): string[] {
  return category === 'restaurants' ? ['restaurants', 'food'] : category === 'food' ? ['food', 'restaurants'] : [category];
}

function readNear(args: Record<string, unknown>) {
  return retryOnTimeout(() => readClient!.rpc('events_near', args).select('raw'));
}

// Read feed-ready posts near a location, for one category, soonest first.
export async function queryEventsNear(opts: {
  lat: number; lng: number; radiusKm: number; category: string;
  afterIso?: string | null; limit: number; offset: number;
  /** Only rows stored under exactly this category (the ingest jobs). */
  exact?: boolean;
}): Promise<ApiPost[]> {
  if (!readClient) return [];
  const stored = opts.exact ? [opts.category] : storedCategories(opts.category);
  const { data, error } = await readNear({
    in_lat: opts.lat,
    in_lng: opts.lng,
    in_radius_km: opts.radiusKm,
    in_categories: stored,
    in_after: opts.afterIso ?? null,
    in_limit: opts.limit,
    in_offset: opts.offset,
  });
  if (error) { console.error('[eventsDb/query]', error.message); return []; }
  // Under the name that was asked for: the feed's chips filter by it.
  return readPosts(data).map(p => (stored.length > 1 ? { ...p, category: opts.category } : p));
}

// Read feed-ready posts near a location across SEVERAL categories at once
// (soonest first). Powers the local chatbot brain, which matches a question to a
// set of categories and answers from one geo query instead of many.
export async function queryEventsNearAny(opts: {
  lat: number; lng: number; radiusKm: number; categories: string[];
  afterIso?: string | null; limit: number; offset: number;
}): Promise<ApiPost[]> {
  if (!readClient || opts.categories.length === 0) return [];
  const { data, error } = await readNear({
    in_lat: opts.lat,
    in_lng: opts.lng,
    in_radius_km: opts.radiusKm,
    in_categories: opts.categories,
    in_after: opts.afterIso ?? null,
    in_limit: opts.limit,
    in_offset: opts.offset,
  });
  if (error) { console.error('[eventsDb/queryAny]', error.message); return []; }
  return readPosts(data);
}

// Top upcoming events near a point across the "going out" categories — powers
// the push digest so it can pull from concerts, sports, art, community, etc.,
// not just the generic events bucket.
const DIGEST_CATEGORIES = ['events', 'music', 'sports', 'art', 'community', 'venues'];

export async function queryTopEventsNear(opts: {
  lat: number; lng: number; radiusKm: number; limit: number;
}): Promise<ApiPost[]> {
  if (!readClient) return [];
  const { data, error } = await readNear({
    in_lat: opts.lat,
    in_lng: opts.lng,
    in_radius_km: opts.radiusKm,
    in_categories: DIGEST_CATEGORIES,
    in_after: new Date().toISOString(),
    in_limit: opts.limit,
    in_offset: 0,
  });
  if (error) { console.error('[eventsDb/topNear]', error.message); return []; }
  return readPosts(data);
}

// Cold-start fallback: when nothing is happening within the user's radius (a tiny
// village with no nearby data even after radius expansion), serve upcoming events
// from anywhere in their country so the feed is never dead. Soonest first.
export async function queryEventsByCountry(opts: {
  country: string; category: string; limit: number; offset: number;
}): Promise<ApiPost[]> {
  if (!readClient || !opts.country) return [];
  const { data, error } = await readClient
    .from('events')
    .select('raw')
    .ilike('country', opts.country)
    .eq('category', opts.category)
    .gt('expires_at', new Date().toISOString())
    .order('start_at', { ascending: true, nullsFirst: false })
    .range(opts.offset, opts.offset + opts.limit - 1);
  if (error) { console.error('[eventsDb/byCountry]', error.message); return []; }
  return readPosts(data);
}

// A sample of live events from everywhere, for the brain's nightly check: a slice
// from a random point of the id order. This used to sort the whole table by
// popularity first, which ran into the 3-second limit as the table grew.
export async function sampleEventsWorldwide(limit = 1000): Promise<ApiPost[]> {
  if (!readClient) return [];
  const from = `${['eb', 'nova', 'tm', 'sg', 'ef'][Math.floor(Math.random() * 5)]}_${Math.random().toString(36).slice(2, 4)}`;
  const { data, error } = await readClient
    .from('events')
    .select('raw')
    .gte('id', from)
    .gt('expires_at', new Date().toISOString())
    .order('id', { ascending: true })
    .limit(Math.min(1000, limit));
  if (error) { console.error('[eventsDb/sample]', error.message); return []; }
  return readPosts(data)
    .filter(p => p.location && Number.isFinite(p.location.lat) && Number.isFinite(p.location.lng));
}

// ── Size ─────────────────────────────────────────────────────────────────────
// The free database plan holds 500 MB and turns read-only beyond it. Measured on
// 30 December 2026: 394 MB with 210,700 rows, and about 1.6 KB for each further
// row with its indexes. This many rows is about 450 MB.
export const ROW_LIMIT = 245_000;
/** Beyond the limit, only for new events close to the people who use the app. */
export const NEAR_RESERVE = 5_000;

/** How many rows there are, roughly (the planner's estimate). Null if unknown. */
export async function countRows(onlyPlaces = false): Promise<number | null> {
  const db = writeClient ?? readClient;
  if (!db) return null;
  try {
    let q = db.from('events').select('id', { count: 'estimated', head: true });
    if (onlyPlaces) q = q.eq('is_event', false);
    const { count, error } = await q.abortSignal(AbortSignal.timeout(8_000));
    return error ? null : count;
  } catch { return null; }
}

/** Which of these ids are in the table. On an error: none, so nothing is added unseen. */
export async function storedIds(ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!writeClient) return out;
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await writeClient
      .from('events').select('id').in('id', ids.slice(i, i + 100)).abortSignal(AbortSignal.timeout(5_000));
    if (!error) for (const r of data ?? []) out.add((r as { id: string }).id);
  }
  return out;
}

/**
 * Go over stored rows of one source, in id order from where the last call
 * stopped, and delete the ones `isBad` picks out. `next` is '' at the end.
 */
export async function dropStored(
  idPrefix: string, source: string, after: string,
  isBad: (r: { title: string | null; event_date_raw: string | null }) => 'rule' | 'model' | false, pages = 12,
): Promise<{ dropped: number; next: string }> {
  // Nothing goes suddenly bad a hundred at a time: that many means the model is wrong.
  // The written rules are the ones every new event passes too, so they may take more:
  // held to 80 as well, the same council meetings came up and were kept every time.
  const MOST = 80, MOST_BY_RULE = 300;
  let dropped = 0, next = after || idPrefix;
  if (!writeClient) return { dropped, next: after };
  for (let i = 0; i < pages; i++) {
    const { data, error } = await writeClient
      .from('events').select('id, title, event_date_raw')
      .gt('id', next).lt('id', idPrefix.replace(/(.)_$/, (_, c: string) => String.fromCharCode(c.charCodeAt(0) + 1))).eq('source', source)
      .order('id', { ascending: true }).limit(1000).abortSignal(AbortSignal.timeout(8_000));
    if (error) break;
    const rows = (data ?? []) as { id: string; title: string | null; event_date_raw: string | null }[];
    const bad: string[] = [];
    for (const [by, most] of [['rule', MOST_BY_RULE], ['model', MOST]] as const) {
      const its = rows.filter(r => isBad(r) === by);
      if (its.length <= most) bad.push(...its.map(r => r.id));
      else console.error(`[eventsDb/drop] refused to delete ${its.length} of ${rows.length} ${source} rows at once (${by}), e.g. "${its[0].title}"`);
    }
    for (let j = 0; j < bad.length; j += 100) {
      const { error: failed } = await writeClient.from('events').delete().in('id', bad.slice(j, j + 100)).abortSignal(AbortSignal.timeout(8_000));
      if (failed) return { dropped, next: after };
      dropped += Math.min(100, bad.length - j);
    }
    if (rows.length < 1000) return { dropped, next: '' };
    next = rows[rows.length - 1].id;
  }
  return { dropped, next };
}

/** Stored events of the next `days` days, in id order after `after`; '' starts over. */
export async function readUpcoming(source: string, after: string, days: number, limit = 200): Promise<{ posts: { post: ApiPost; country: string | null }[]; next: string }> {
  if (!writeClient) return { posts: [], next: after };
  const { data, error } = await writeClient
    .from('events').select('id, country, raw')
    .gt('id', after || 'nova_').lt('id', 'novb').eq('source', source)
    .gt('expires_at', new Date().toISOString()).lt('expires_at', new Date(Date.now() + (days + 1) * 86_400_000).toISOString())
    .order('id', { ascending: true }).limit(limit).abortSignal(AbortSignal.timeout(8_000));
  if (error) return { posts: [], next: after };
  const rows = (data ?? []) as { id: string; country: string | null; raw: StoredPost }[];
  return { posts: rows.map(r => ({ post: unpackPost(r.raw), country: r.country })), next: rows.length < limit ? '' : rows[rows.length - 1].id };
}

export async function deleteEvents(ids: string[]): Promise<number> {
  if (!writeClient || ids.length === 0) return 0;
  const { error } = await writeClient.from('events').delete().in('id', ids.slice(0, 100)).abortSignal(AbortSignal.timeout(8_000));
  return error ? 0 : Math.min(100, ids.length);
}

/** Listings whose category their ticket platform stated — lessons for the scout. */
export async function readTopicExamples(topics: string[], limit: number): Promise<{ title: string; category: string }[]> {
  if (!readClient) return [];
  const per = Math.ceil(limit / topics.length);
  const lists = await Promise.all(topics.map(async category => {
    const day = new Date(Date.now() + Math.floor(Math.random() * 60) * 86_400_000).toISOString();
    const { data } = await readClient
      .from('events').select('title, category')
      .eq('category', category).in('source', ['tm', 'eb', 'sg', 'ef']).gte('start_at', day)
      .order('start_at', { ascending: true }).limit(per)
      .abortSignal(AbortSignal.timeout(4_000));
    return (data ?? []) as { title: string | null; category: string }[];
  }));
  // Shuffled, so the model doesn't see a hundred concerts and then a hundred matches.
  return lists.flat().filter((r): r is { title: string; category: string } => Boolean(r.title))
    .map(r => [Math.random(), r] as const).sort((x, y) => x[0] - y[0]).map(([, r]) => r);
}

// ── Map pins ─────────────────────────────────────────────────────────────────
// Only the handful of columns a pin needs, never `raw`: the full post is read
// one at a time, when somebody taps a pin.
const PIN_COLUMNS = 'id, category, lat, lng, title, event_date_raw';
const PIN_PAGE = 1000;           // PostgREST's row cap per request
const PIN_MAX_PAGES = 150;
const PIN_PARALLEL = 4;          // the pool is shared with the feed and ingestion
const PIN_TIMEOUT_MS = 6_000;
// The worldwide read runs behind the scenes, and its first page comes from disk when
// nobody has looked for a while. At 6 s it gave up, and the globe came back empty.
const WORLD_TIMEOUT_MS = 18_000;

/** The categories events are filed under; one index range each. */
const EVENT_CATEGORIES = ['events', 'community', 'art', 'music', 'sports', 'food', 'fitness', 'outdoors', 'travel', 'tech', 'pets', 'lifestyle', 'sightseeing', 'shops', 'fashion', 'venues'];

/**
 * Every live event on Earth, for the globe. Read category by category, in date
 * order: that follows the (category, start_at) index, so it never has to look at
 * the hundred thousand places in the same table. Throws on a failed page: a
 * globe quietly missing a third of its events must not be cached as complete.
 */
export async function readAllEventPins(): Promise<PinRow[]> {
  const db = writeClient ?? readClient;
  if (!db) return [];
  const now = new Date().toISOString();
  const today = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();
  const out: PinRow[] = [];
  let pages = 0;
  const queue = [...EVENT_CATEGORIES];
  await Promise.all(Array.from({ length: PIN_PARALLEL }, async () => {
    for (let category = queue.shift(); category; category = queue.shift()) {
      for (let from = 0; pages < PIN_MAX_PAGES; from += PIN_PAGE) {
        pages++;
        const { data, error } = await db
          .from('events')
          .select(PIN_COLUMNS)
          .eq('category', category).gte('start_at', today).gt('expires_at', now).eq('is_event', true)
          .order('start_at', { ascending: true }).order('id', { ascending: true })
          .range(from, from + PIN_PAGE - 1)
          .abortSignal(AbortSignal.timeout(WORLD_TIMEOUT_MS));
        if (error) throw new Error(`[eventsDb/pins] ${error.message || 'page failed'}`);
        out.push(...((data ?? []) as PinRow[]));
        if ((data?.length ?? 0) < PIN_PAGE) break;
      }
    }
  }));
  return out;
}

function boxPolygon({ west: w, south: s, east: e, north: n }: Box): string {
  return `SRID=4326;POLYGON((${w} ${s},${e} ${s},${e} ${n},${w} ${n},${w} ${s}))`;
}

/** Everything inside a box: events first (soonest first), then places. */
export async function readPinsInBox(box: Box, opts: { eventsOnly: boolean; limit: number }): Promise<PinRow[]> {
  if (!readClient) return [];
  const page = async (from: number) => {
    let q = readClient
      .from('events')
      .select(PIN_COLUMNS)
      .gt('expires_at', new Date().toISOString())
      // Through the spatial index: comparing lat and lng read the whole table.
      .filter('geom', 'ov', boxPolygon(box));
    if (opts.eventsOnly) q = q.eq('is_event', true);
    const { data, error } = await q
      .order('is_event', { ascending: false })
      .order('start_at', { ascending: true, nullsFirst: false })
      .order('id', { ascending: true })
      .range(from, from + PIN_PAGE - 1)
      .abortSignal(AbortSignal.timeout(PIN_TIMEOUT_MS));
    if (error) throw new Error(`[eventsDb/pinBox] ${error.message || 'query failed'}`);
    return (data ?? []) as PinRow[];
  };
  const rows: PinRow[] = [];
  for (let from = 0; from < opts.limit; from += PIN_PAGE) {
    const got = await page(from);
    rows.push(...got);
    if (got.length < PIN_PAGE) break;
  }
  return rows;
}

/** One full, feed-ready post — what a tapped pin opens. */
export async function readPostById(id: string): Promise<ApiPost | null> {
  if (!readClient) return null;
  const { data, error } = await readClient
    .from('events').select('raw').eq('id', id).limit(1)
    .abortSignal(AbortSignal.timeout(PIN_TIMEOUT_MS));
  if (error) throw new Error(`[eventsDb/post] ${error.message || 'query failed'}`);
  return readPosts(data)[0] ?? null;
}

/** OpenStreetMap places still without a photo, in id order after `afterId`. */
export async function readBarePlaces(afterId: string, limit: number): Promise<ApiPost[]> {
  if (!writeClient) return [];
  const { data, error } = await writeClient
    .from('events').select('raw')
    .gt('id', afterId || 'osm_').lt('id', 'osn').eq('image', '').gt('expires_at', new Date().toISOString())
    .order('id', { ascending: true }).limit(limit)
    .abortSignal(AbortSignal.timeout(8_000));
  if (error) throw new Error(`[eventsDb/bare] ${error.message || 'query failed'}`);
  return readPosts(data);
}

/** Give a stored place the photo that was found for it. */
export async function savePhoto(post: ApiPost, image: string): Promise<boolean> {
  if (!writeClient) return false;
  try {
    const { error } = await writeClient.from('events')
      .update({ image, raw: packPost({ ...post, image }) }).eq('id', post.id)
      .abortSignal(AbortSignal.timeout(8_000));
    return !error;
  } catch { return false; }
}

// ── Photos from their own pages ──────────────────────────────────────────────

const LOOK_AGAIN_DAYS = 30;
const epochDay = () => Math.floor(Date.now() / 86_400_000);

export interface PhotolessRow { id: string; title: string; url: string; lat: number | null; lng: number | null }

/**
 * Scout events and places without a photo of their own whose page nobody has
 * searched yet. Only what the search needs: the rows are read again to be changed.
 */
export async function readPhotoless(): Promise<PhotolessRow[]> {
  if (!writeClient) return [];
  const out: PhotolessRow[] = [];
  await Promise.all(([['nova_', 'novb'], ['osm_', 'osn']] as const).map(async ([from, to]) => {
    for (let after: string = from; ;) {
      const { data, error } = await writeClient
        .from('events').select('id, title, lat, lng, url:raw->>eventUrl')
        .gt('id', after).lt('id', to).gt('expires_at', new Date().toISOString())
        .or('image.eq."",image.is.null,raw->>imageOf.not.is.null')
        .or(`raw->>looked.is.null,raw->>looked.lt.${epochDay() - LOOK_AGAIN_DAYS}`)
        .not('raw->>eventUrl', 'like', '%openstreetmap.org%')
        .order('id', { ascending: true }).limit(1000).abortSignal(AbortSignal.timeout(12_000));
      if (error) { console.error(`[eventsDb/photoless] ${error.message || 'query failed'}`); return; }
      const rows = (data ?? []) as unknown as PhotolessRow[];
      out.push(...rows.filter(r => r.title && r.url));
      if (rows.length < 1000) return;
      after = rows[rows.length - 1].id;
    }
  }));
  return out;
}

/** Store what the search found: a photo, or (null) that the page has none. */
export async function savePagePhotos(found: Map<string, string | null>): Promise<number> {
  if (!writeClient) return 0;
  const ids = [...found.keys()];
  let saved = 0;
  for (let i = 0; i < ids.length; i += 50) {
    try {
      const { data, error } = await writeClient.from('events')
        .select('id, source, category, title, city, country, lat, lng, start_at, event_date_raw, is_event, popularity, expires_at, image, raw')
        .in('id', ids.slice(i, i + 50)).abortSignal(AbortSignal.timeout(8_000));
      if (error) continue;
      const rows = ((data ?? []) as (EventRow & { raw: StoredPost })[])
        .filter(r => !r.image || r.raw.imageOf)   // got its own photo in the meantime
        .map(r => {
          const image = found.get(r.id) ?? '';
          const { imageOf: _town, images: _more, looked: _before, ...rest } = r.raw;
          void _town; void _more; void _before;
          return { ...r, image, raw: { ...rest, image, ...(image ? {} : { looked: epochDay() }) } };
        });
      if (rows.length && !(await upsertChunk(rows, UPSERT_TIMEOUT_MS))) saved += rows.length;
    } catch { /* they come up again next time */ }
  }
  return saved;
}

/**
 * Pictures that can go dead: Google's links are temporary, and a bare web address
 * was never a picture. Only OSM places and SeatGeek venues get Google photos. The
 * picking happens here: the same test inside the database ran into its time limit.
 */
export async function readDoubtfulPhotos(): Promise<{ id: string; image: string }[]> {
  if (!writeClient) return [];
  const out: { id: string; image: string }[] = [];
  for (const [from, to] of [['osm_', 'osn'], ['sg_', 'sh']]) {
    for (let after = from; ;) {
      const { data, error } = await writeClient.from('events').select('id, image')
        .gt('id', after).lt('id', to).order('id', { ascending: true }).limit(1000).abortSignal(AbortSignal.timeout(12_000));
      if (error) { console.error(`[eventsDb/doubtful] ${error.message || 'query failed'}`); break; }
      out.push(...(data as { id: string; image: string }[]).filter(r => r.image && (r.image.includes('googleusercontent.com') || isBareAddress(r.image))));
      if (data.length < 1000) break;
      after = data[data.length - 1].id;
    }
  }
  return out;
}

/** Take dead pictures off their posts, which puts the posts back in the search for a photo. */
export async function clearPhotos(dead: Map<string, string>): Promise<number> {
  if (!writeClient) return 0;
  const ids = [...dead.keys()];
  let cleared = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const { data, error } = await writeClient.from('events')
      .select('id, source, category, title, city, country, lat, lng, start_at, event_date_raw, is_event, popularity, expires_at, image, raw')
      .in('id', ids.slice(i, i + 50)).abortSignal(AbortSignal.timeout(8_000));
    if (error) continue;
    const rows = ((data ?? []) as (EventRow & { raw: StoredPost })[])
      .filter(r => r.image === dead.get(r.id))   // it may have a new one by now
      .map(r => {
        const { images: _more, looked: _before, ...rest } = r.raw;
        void _more; void _before;
        return { ...r, image: '', raw: { ...rest, image: '' } };
      });
    if (rows.length && !(await upsertChunk(rows, UPSERT_TIMEOUT_MS))) cleared += rows.length;
  }
  return cleared;
}

// ── Housekeeping ─────────────────────────────────────────────────────────────
//
// This used to be `DELETE FROM events WHERE expires_at < now()` with no bound
// and no timeout, run at the END OF EVERY SLICE — up to 18 times per workflow
// run, every 30 minutes, forever. pg_stat_statements has it at 23,359 calls,
// against 60,334 upserts: more than a third of all the write traffic this app
// generates was this one statement, tidying up after itself.
//
// The DELETE is fast (mean 1.1ms), so it was never slow — it was just constant,
// and every call occupies a PostgREST pool connection that an ingest upsert then
// has to queue behind. That queueing is what the `Gateway Timeout` entries
// actually were.
//
// And it bought nothing. Expired rows are already invisible to readers (every
// query filters `expires_at > now()`), so deleting them is pure housekeeping and
// can happen once an hour instead of eighteen times a run.
//
// Now: at most one purge an hour app-wide, a bounded number of rows, and a hard
// timeout. Deleting by explicit id list keeps each statement small and known.

const PURGE_LOCK_TTL_S = 60 * 60;
const PURGE_MAX_ROWS = 6_000;     // an hour's worth: thousands of events end every day
const PURGE_CHUNK = 200;
const PURGE_TIMEOUT_MS = 8_000;
// Expired rows are harmless, so let them settle before deleting. This keeps the
// purge off rows an in-flight ingest may be re-upserting right now.
const PURGE_GRACE_MS = 60 * 60 * 1000;

/**
 * Whether this invocation is the one that should purge. Backed by an atomic
 * Redis counter so only the first caller in the hour does the work. Without
 * Redis there is nothing to coordinate with, so fall back to a 1-in-12 chance —
 * roughly once per workflow run, instead of once per slice.
 */
async function shouldPurgeNow(): Promise<boolean> {
  const hour = new Date().toISOString().slice(0, 13); // YYYY-MM-DDTHH
  const n = await cacheIncr(`nova:purge:${hour}`, PURGE_LOCK_TTL_S);
  if (n === null) return Math.random() < 1 / 12;
  return n === 1;
}

/** Delete a bounded slice of long-expired rows. Never throws, never blocks. */
export async function purgeExpiredEvents(opts: { force?: boolean; knownCentres?: KnownCentre[] } = {}): Promise<number> {
  if (!writeClient) return 0;
  if (!opts.force && !(await shouldPurgeNow())) return 0;

  return await purgeExpiredSlice()
    + await dedupeLegacyCrawlerRows()
    + (opts.knownCentres?.length ? await purgeMislocatedEventbriteRows(opts.knownCentres) : 0);
}

// ── Eventbrite rows pinned on another town ───────────────────────────────────
// Eventbrite listings carry no coordinates, so each one was pinned at the centre
// of the town whose page it was read from — including listings for OTHER towns
// that page happened to show. Measured 2026-11-12: Bratislava, Steyr, Freistadt
// and Hollabrunn events all sat on Mödling's centre point, 10 km from Baden,
// where they surfaced as "nearby" events. The source no longer keeps such
// listings (fetchEventbriteEvents); this removes the ones already stored.
//
// The pin itself says which town it belongs to: these rows sit EXACTLY on the
// centre point of a town the ingest sweeps (its CITIES list). A row on that
// point naming a different town was put there by the old fallback.
//
// Deliberately NOT a "most rows on this point" vote — a dry run against the
// production rows showed why: on Naples' centre, 17 rows from Ashburn
// (Virginia) outnumber Naples' own, so a vote would have deleted Naples and
// kept the strays; on Zürich's, the strays outnumbered Zürich so nothing was
// judged at all.
export interface KnownCentre { city: string; lat: number; lng: number }
const MISLOCATED_SCAN_PAGES = 10;
const MISLOCATED_MAX_DELETE = 1_000;
const CENTRE_MATCH_DEG = 0.0001; // ~10 m: the pin IS the centre, not merely near it

export function strayOnKnownCentre(
  rows: { id: string; city: string | null; lat: number | null; lng: number | null }[],
  centres: KnownCentre[],
): string[] {
  const doomed: string[] = [];
  for (const r of rows) {
    if (r.lat == null || r.lng == null || !r.city) continue;
    const home = centres.find(c =>
      Math.abs(c.lat - (r.lat as number)) < CENTRE_MATCH_DEG && Math.abs(c.lng - (r.lng as number)) < CENTRE_MATCH_DEG);
    if (home && !sameCityish(r.city, home.city)) doomed.push(r.id);
  }
  return doomed;
}

async function purgeMislocatedEventbriteRows(centres: KnownCentre[]): Promise<number> {
  if (!writeClient) return 0;
  try {
    const rows: { id: string; city: string | null; lat: number | null; lng: number | null }[] = [];
    for (let page = 0; page < MISLOCATED_SCAN_PAGES; page++) {
      const { data, error } = await writeClient
        .from('events')
        .select('id, city, lat, lng')
        .eq('source', 'eb')
        .order('id', { ascending: true })
        .range(page * 1000, page * 1000 + 999)
        .abortSignal(AbortSignal.timeout(PURGE_TIMEOUT_MS));
      if (error || !data?.length) break;
      rows.push(...(data as typeof rows));
      if (data.length < 1000) break;
    }
    const doomed = strayOnKnownCentre(rows, centres).slice(0, MISLOCATED_MAX_DELETE);
    let deleted = 0;
    for (let i = 0; i < doomed.length; i += DEDUPE_DELETE_CHUNK) {
      const chunk = doomed.slice(i, i + DEDUPE_DELETE_CHUNK);
      const { error } = await writeClient
        .from('events')
        .delete()
        .in('id', chunk)
        .abortSignal(AbortSignal.timeout(PURGE_TIMEOUT_MS));
      if (error) { console.error('[eventsDb/mislocated]', error.message); break; }
      deleted += chunk.length;
    }
    return deleted;
  } catch (err) {
    console.error('[eventsDb/mislocated]', err instanceof Error ? err.message : 'mislocated purge failed');
    return 0;
  }
}

async function purgeExpiredSlice(): Promise<number> {
  if (!writeClient) return 0;
  const cutoff = new Date(Date.now() - PURGE_GRACE_MS).toISOString();
  try {
    let deleted = 0;
    while (deleted < PURGE_MAX_ROWS) {
      const n = await purgeOneChunk(cutoff);
      deleted += n;
      if (n < PURGE_CHUNK) break;
    }
    return deleted;
  } catch (err) {
    console.error('[eventsDb/purge]', err instanceof Error ? err.message : 'purge failed');
    return 0;
  }
}

async function purgeOneChunk(cutoff: string): Promise<number> {
  if (!writeClient) return 0;
  const { data, error } = await writeClient
    .from('events')
    .select('id')
    .lt('expires_at', cutoff)
    .order('expires_at', { ascending: true })
    .limit(PURGE_CHUNK)
    .abortSignal(AbortSignal.timeout(PURGE_TIMEOUT_MS));
  if (error || !data?.length) return 0;
  const ids = (data as { id: string }[]).map(r => r.id);
  const { error: delError } = await writeClient
    .from('events')
    .delete()
    .in('id', ids)
    .abortSignal(AbortSignal.timeout(PURGE_TIMEOUT_MS));
  if (delError) { console.error('[eventsDb/purge]', delError.message); return 0; }
  return ids.length;
}

// ── Legacy crawler copies ────────────────────────────────────────────────────
// Until 2026-11-12 the web crawler's ids ended in the event's POSITION in the
// listing (`nova_founders-fest-vienna-2026_2026-11-13_7`), so every crawl stored
// the same event again under a new number: 12,410 rows for 3,745 events. The ids
// are content-derived now (`…_h<hash>`, see crawledEventId), which stops new
// copies; this removes the old ones a bounded slice at a time, keeping one row
// per event. It rides on the hourly purge lock, so it costs nothing extra once
// the backlog is gone — the query then simply matches no rows.
const LEGACY_ID_RE = /_\d+$/;
const DEDUPE_SCAN_PAGES = 5;      // × 1000 ids (PostgREST's default max rows)
const DEDUPE_MAX_DELETE = 2_000;
const DEDUPE_DELETE_CHUNK = 200;

/** Group legacy crawler ids by event and return every id but one per group. */
export function legacyDuplicateIds(ids: string[]): string[] {
  const keep = new Set<string>();
  const extra: string[] = [];
  for (const id of ids) {
    if (!id.startsWith('nova_') || !LEGACY_ID_RE.test(id)) continue;
    const key = id.replace(LEGACY_ID_RE, '');
    if (keep.has(key)) extra.push(id);
    else keep.add(key);
  }
  return extra;
}

async function dedupeLegacyCrawlerRows(): Promise<number> {
  if (!writeClient) return 0;
  try {
    const ids: string[] = [];
    for (let page = 0; page < DEDUPE_SCAN_PAGES; page++) {
      const { data, error } = await writeClient
        .from('events')
        .select('id')
        .eq('source', 'nova')
        .filter('id', 'match', '_[0-9]+$')
        .order('id', { ascending: true })
        .range(page * 1000, page * 1000 + 999)
        .abortSignal(AbortSignal.timeout(PURGE_TIMEOUT_MS));
      if (error || !data?.length) break;
      ids.push(...(data as { id: string }[]).map(r => r.id));
      if (data.length < 1000) break;
    }
    const doomed = legacyDuplicateIds(ids).slice(0, DEDUPE_MAX_DELETE);
    let deleted = 0;
    for (let i = 0; i < doomed.length; i += DEDUPE_DELETE_CHUNK) {
      const chunk = doomed.slice(i, i + DEDUPE_DELETE_CHUNK);
      const { error } = await writeClient
        .from('events')
        .delete()
        .in('id', chunk)
        .abortSignal(AbortSignal.timeout(PURGE_TIMEOUT_MS));
      if (error) { console.error('[eventsDb/dedupe]', error.message); break; }
      deleted += chunk.length;
    }
    return deleted;
  } catch (err) {
    console.error('[eventsDb/dedupe]', err instanceof Error ? err.message : 'dedupe failed');
    return 0;
  }
}
