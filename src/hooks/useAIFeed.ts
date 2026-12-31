'use client';

import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { Post, LocationState } from '@/types';
import { apiUrl } from '@/lib/apiBase';
import { restampDistances, metresBetween, coarse, FEED_REFRESH_MOVE_M } from '@/lib/liveLocation';
import { withoutEndedEvents } from '@/lib/brain/expiry';
import { splitLocal, byDistance, cityFetchRadiusKm, isMetro, ownVillageFirst, type UserPlace } from '@/lib/localFirst';
import { rankPosts } from '@/lib/brain/client';
import { isSnowSeason } from '@/lib/season';
import { isManualLocation } from '@/lib/locationMode';
import { photoOf, photosFirst } from '@/lib/postPhoto';

// Cache settings — localStorage so reopening the app shows content instantly
const CACHE_PREFIX     = 'nova_feed_v8_';
// How old a saved feed may be and still be shown while the new one loads.
const SAVED_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// Radius tiers (km) — expand when current radius is exhausted; after the last
// tier, widen the date window instead (next 60 days → next 180 days). The first
// tier is deliberately city-tight (15 km) so a small town (e.g. Baden) surfaces
// its OWN events/places first and only pulls a bigger neighbour (Vienna, ~24 km)
// in under the "nearby towns" divider once the local tier is exhausted.
const RADIUS_TIERS = [15, 45, 100, 200];
const DAYS_TIERS   = [60, 180];

// The first (local) radius tier adapts to the place: a town keeps the tight
// district ring, a metropolis gets a wider one. Falls back to RADIUS_TIERS[0].
function localTier(loc: LocationState | null): number {
  const km = loc?.localKm;
  return typeof km === 'number' && km > 0 ? km : RADIUS_TIERS[0];
}

// Blend mode (discover, no chip selected): the feed rotates through EVERY
// category as the user scrolls, so the stream never runs out and always mixes
// events, food, music, places, sightseeing, etc. — the endless doom-scroll.
const BLEND_CATEGORIES = [
  'events', 'music', 'restaurants', 'art', 'food', 'sports', 'venues',
  'lifestyle', 'community', 'sightseeing', 'outdoors', 'hotels', 'fitness', 'rentals',
  'shops', 'tech', 'fashion', 'travel', 'pets',
];
// A village has no art scene or tech meetups to open with — it has a mountain,
// a view and a place to eat. What it does have leads; the rest still follows.
const VILLAGE_FIRST = ['events', 'sightseeing', 'outdoors', 'restaurants', 'community', 'hotels'];

/** The Discover rotation for this place, at this time of year. */
export function blendCategoriesFor(loc: Pick<LocationState, 'lat' | 'kind'> | null, now = new Date()): string[] {
  const village = loc?.kind === 'village';
  const order = village ? [...new Set([...VILLAGE_FIRST, ...BLEND_CATEGORIES])] : [...BLEND_CATEGORIES];
  // Skiing, sledging and ice rinks: second in a village, a few cards in for a
  // city, and not at all in summer.
  if (isSnowSeason(loc?.lat, now)) order.splice(village ? 1 : 5, 0, 'snow');
  return order;
}
// Pages per category per phase before it steps aside for the others. Deep enough
// for a big city's catalogue; it only bounds a source that never says "no more".
const BLEND_MAX_PAGES = 12;
// One fetchMore() keeps requesting until it has added this many posts…
const BLEND_MIN_NEW = 6;
// …or spent this many requests (most are answered from the prefetch buffer).
const BLEND_MAX_REQUESTS = 6;
// Categories requested side by side within one call.
const BLEND_PARALLEL = 3;

// Posts requested per page. The feed route caps at 20; 16 gives big batches so
// the user scrolls a long way between network round-trips.
const PAGE_COUNT = 16;

// Hard ceiling on any single feed request. The server allows up to 60s, but a
// stalled upstream (a hung Ticketmaster/Overpass socket, flaky mobile network)
// must never leave the user staring at an infinite spinner — we abort and treat
// it as an empty page, which makes the feed expand its radius or show its
// honest end-state instead of hanging forever.
const FETCH_TIMEOUT_MS = 22_000;

// fetch() that always rejects after FETCH_TIMEOUT_MS. AbortSignal.timeout is
// widely supported; the manual fallback covers any runtime that lacks it.
function fetchWithTimeout(url: string): Promise<Response> {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  return fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

// The streaming read is bounded by SILENCE, not by total duration. A cold city
// legitimately takes ~20s (Overpass), which the flat 22s cap above was cutting
// off just as the answer arrived; but a socket that has said nothing for this
// long is genuinely hung. Each chunk resets the clock.
const STREAM_IDLE_MS = 20_000;

interface CacheEntry { posts: Post[]; timestamp: number; page: number; radiusTier: number }

function cacheKey(city: string, category: string): string {
  return `${CACHE_PREFIX}${city.toLowerCase().replace(/\s+/g, '_')}_${category}`;
}

function readCache(city: string, category: string): CacheEntry | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(cacheKey(city, category));
    if (!raw) return null;
    const entry: CacheEntry = JSON.parse(raw);
    if (Date.now() - entry.timestamp > SAVED_MAX_AGE_MS) return null;
    return entry;
  } catch { return null; }
}

function writeCache(city: string, category: string, posts: Post[], page: number, radiusTier: number): void {
  if (typeof window === 'undefined') return;
  try {
    // Cap stored posts so localStorage never fills up with an endless feed
    const entry: CacheEntry = { posts: posts.slice(0, 60), timestamp: Date.now(), page, radiusTier };
    localStorage.setItem(cacheKey(city, category), JSON.stringify(entry));
  } catch { /* storage full */ }
}

// ── Cross-page / cross-category dedupe ───────────────────────────────────────
// The server dedupes within one response, but the client stitches together many
// responses: the discover blend rotates through ~18 categories, tourism and
// sponsored results merge in separately, and the same real-world event is often
// listed twice by the same source under different ids (two Eventbrite listings
// for one concert). Matching on `id` alone therefore let visible duplicates
// through — the same card twice in the feed and twice in the trending rail.
// We key on what actually identifies an event to a human: its title plus its
// date (or its venue, for places).
function contentKey(p: Post): string {
  // NFD strips accents, but ß is not decomposed by it — without the explicit
  // map, "Größenwahn" and "Grossenwahn" hash differently and the duplicate slips
  // through. Same for the other non-decomposing Latin letters.
  const title = (p.caption?.split('\n')[0] ?? '')
    .toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss').replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/ð/g, 'd').replace(/þ/g, 'th')
    .replace(/[^a-z0-9]/g, '').slice(0, 44);
  if (!title) return `id:${p.id}`;
  const when = p.eventDateRaw ?? p.location?.name?.toLowerCase().replace(/[^a-z0-9]/g, '') ?? '';
  return `${title}|${when}`;
}

/** Append `incoming` to `existing`, dropping anything already shown. */
export function mergeUnique(existing: Post[], incoming: Post[]): Post[] {
  const ids = new Set(existing.map(p => p.id));
  const keys = new Set(existing.map(contentKey));
  const fresh: Post[] = [];
  for (const p of incoming) {
    const k = contentKey(p);
    if (ids.has(p.id) || keys.has(k)) continue;
    ids.add(p.id);
    keys.add(k);
    fresh.push(p);
  }
  return fresh.length ? [...existing, ...fresh] : existing;
}

/**
 * Merge a later, richer version of posts we are already showing.
 *
 * The cold-start stream delivers each card twice: once as soon as it is real and
 * ranked, and again once its photo has been chased down. The second delivery is
 * the SAME post with a picture — which `mergeUnique` would discard as a
 * duplicate, leaving the feed on the photoless copies for good. This replaces
 * them in place (same slot, same order, so React swaps the image rather than
 * reflowing the list) and appends anything genuinely new.
 */
export function mergeUpgrade(existing: Post[], incoming: Post[]): Post[] {
  if (incoming.length === 0) return existing;
  if (existing.length === 0) return incoming;

  const byId  = new Map(incoming.map(p => [p.id, p]));
  const byKey = new Map(incoming.map(p => [contentKey(p), p]));

  const replaced = new Set<string>();
  const upgraded = existing.map(p => {
    const next = byId.get(p.id) ?? byKey.get(contentKey(p));
    if (!next) return p;
    replaced.add(next.id);
    return next;
  });

  return mergeUnique(upgraded, incoming.filter(p => !replaced.has(p.id)));
}

// Remove events whose date has already passed (in the user's own timezone —
// the old UTC comparison kept yesterday's events alive past local midnight).
// Sightseeing / places carry no date and are always kept.
function filterExpired(posts: Post[]): Post[] {
  return withoutEndedEvents(posts);
}

// ─────────────────────────────────────────────────────────────────────────────

interface FeedResponse { posts?: Post[]; hasMore?: boolean; city?: string; reason?: string }

/** One NDJSON line from `/api/feed?stream=1`. */
type FeedChunk =
  | ({ type: 'meta' } & FeedResponse)
  | ({ type: 'posts'; posts: Post[] })
  | ({ type: 'done' } & FeedResponse);

/**
 * Read the feed as a stream, handing each early batch to `onPartial` and
 * resolving with the final body — the same shape the plain JSON route returns,
 * so every caller downstream is unchanged.
 *
 * Falls back to reading the whole body at once wherever streaming isn't
 * available (some Capacitor WebViews hand back a response with no `body`), which
 * degrades to exactly today's behaviour rather than failing.
 */
async function streamFeed(url: string, onPartial: (posts: Post[]) => void): Promise<FeedResponse | null> {
  const ctrl = new AbortController();
  let timer = setTimeout(() => ctrl.abort(), STREAM_IDLE_MS);
  const resetIdle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctrl.abort(), STREAM_IDLE_MS);
  };

  // Last batch we actually showed the user. If the connection dies after we've
  // painted real cards, that's a completed page as far as the feed is concerned
  // — reporting null would make it widen the radius and stack on more content
  // underneath what's already on screen.
  let latest: Post[] | null = null;
  let done: FeedResponse | null = null;

  const handle = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: FeedChunk;
    try { msg = JSON.parse(trimmed) as FeedChunk; } catch { return; }
    if (msg.type === 'posts' && Array.isArray(msg.posts)) {
      latest = msg.posts;
      onPartial(msg.posts);
    } else if (msg.type === 'done') {
      done = msg;
    }
  };

  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/x-ndjson' } });
    if (!res.ok) return null;

    if (!res.body?.getReader) {
      for (const line of (await res.text()).split('\n')) handle(line);
      return done ?? (latest ? { posts: latest, hasMore: true } : null);
    }

    const reader  = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done: finished } = await reader.read();
      if (finished) break;
      resetIdle();
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        handle(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    handle(buf); // trailing line, if the stream ended without a newline
    return done ?? (latest ? { posts: latest, hasMore: true } : null);
  } catch {
    // Aborted or network error — keep whatever we already painted.
    return done ?? (latest ? { posts: latest, hasMore: true } : null);
  } finally {
    clearTimeout(timer);
  }
}

interface UseAIFeedReturn {
  posts: Post[];
  loading: boolean;
  hasMore: boolean;
  fetchMore: (category?: string) => Promise<void>;
  reset: () => void;
  // Index into `posts` where results from BEYOND the user's city (expanded
  // radius — nearby towns) begin. null while everything shown is still local.
  nearbyStartIndex: number | null;
  // Why the last page came back empty, when the server could tell us. Lets the
  // UI say "we couldn't reach the places service" (and offer a retry) instead of
  // the misleading "there's nothing here".
  emptyReason: string | null;
}

/**
 * `canReorder`: is the user still at the top of the feed? Only then may the saved
 * feed be swapped for the new one; anybody already reading keeps their place.
 */
export function useAIFeed(location: LocationState | null, canReorder: () => boolean = () => true): UseAIFeedReturn {
  const [posts, setPosts]     = useState<Post[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [nearbyStartIndex, setNearbyStartIndex] = useState<number | null>(null);
  const [emptyReason, setEmptyReason] = useState<string | null>(null);
  const nearbyStartRef = useRef<number | null>(null);

  const pageRef       = useRef(0);
  const radiusTierRef = useRef(0);
  const daysTierRef   = useRef(0);
  const inFlightRef   = useRef(false);
  const categoryRef   = useRef<string>('discover');
  // On screen is the feed saved last time, waiting for the new one.
  const showingSavedRef = useRef(false);
  const savedIdsRef     = useRef<Set<string>>(new Set());
  const refreshTimer  = useRef<ReturnType<typeof setInterval> | null>(null);
  const tourismFetchedRef = useRef<Set<string>>(new Set());
  const sponsoredFetchedRef = useRef<Set<string>>(new Set());
  const blendStepRef  = useRef(0); // discover blend calls made since the last reset
  // Local-first blend state (see fetchBlend).
  const phaseRef      = useRef<'city' | 'nearby'>('city');
  const ringRef       = useRef(0);
  const catPageRef    = useRef<Map<string, number>>(new Map());
  const catDoneRef    = useRef<Set<string>>(new Set());
  const rotRef        = useRef(0);
  // Bumped by reset(): identifies the current load (see fetchMore).
  const genRef        = useRef(0);
  // Until when the server has asked us to slow down (HTTP 429).
  const rateLimitedUntilRef = useRef(0);
  // Neighbouring towns' posts met during the own-town phase, shown after it.
  const heldRef       = useRef<Post[]>([]);
  // Posts nobody has a photo of: shown once this phase's posts with one are through.
  const lateRef       = useRef<Post[]>([]);
  // What's on screen right now, readable synchronously inside fetchBlend.
  const postsRef      = useRef<Post[]>([]);
  useEffect(() => { postsRef.current = posts; }, [posts]);
  // Next-page prefetch buffer: params-string → parsed response promise
  const prefetchRef   = useRef<Map<string, Promise<FeedResponse | null>>>(new Map());

  // ── Expired-event cleanup interval (runs every 10 min) ────────────────────
  useEffect(() => {
    const timer = setInterval(() => {
      setPosts(prev => {
        const fresh = filterExpired(prev);
        return fresh.length !== prev.length ? fresh : prev;
      });
    }, 10 * 60 * 1000);
    return () => clearInterval(timer);
  }, []);

  // ── The feed from last time, at once ──────────────────────────────────────
  // Called at the start of a load that has nothing on screen. The first answers
  // then take its place. It used to be restored in an effect of its own, under the
  // wrong category and wiped again by the reset that follows every city change, so
  // opening the app always began with a blank feed.
  function showSaved(city: string, category: string) {
    if (postsRef.current.length > 0) return;
    const entry = readCache(city, category);
    if (!entry) return;
    // Paid posts are fetched live, never replayed: their campaign may be over.
    let saved = filterExpired(entry.posts).filter(p => !p.isSponsored);
    if (category === 'discover') saved = splitLocal(saved, userPlace(location))[0];
    if (saved.length === 0) return;
    showingSavedRef.current = true;
    savedIdsRef.current = new Set(saved.map(p => p.id));
    postsRef.current = saved;
    setPosts(saved);
  }

  // The latest location, for timers and callbacks that outlive a render — the
  // 5-minute refresh below used to keep refreshing for wherever the user was
  // when the city last changed, however far they had walked since.
  const locationRef = useRef(location);
  useEffect(() => { locationRef.current = location; }, [location]);

  // ── Background refresh every 5 minutes for fresh events ───────────────────
  useEffect(() => {
    if (refreshTimer.current) clearInterval(refreshTimer.current);
    refreshTimer.current = setInterval(() => {
      const loc = locationRef.current;
      const city = loc?.city;
      if (!city || inFlightRef.current) return;
      void silentRefresh(city, loc, categoryRef.current);
    }, 5 * 60 * 1000);
    return () => { if (refreshTimer.current) clearInterval(refreshTimer.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location?.city]);

  // ── Silent background refresh: fetch page 0, prepend truly new posts ──────
  async function silentRefresh(city: string, loc: LocationState | null, category: string) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      // In Discover the refresh is the head of the OWN-TOWN stream, so it asks
      // for the town's radius and keeps only the town's posts — anything else
      // would land above the "nearby towns" divider.
      const isBlend = category === 'discover';
      const user = userPlace(loc);
      const radius = isBlend && user ? cityFetchRadiusKm(user) : localTier(loc);
      const params = buildParams(loc, category, 0, radius, DAYS_TIERS[0]);
      const res = await fetchWithTimeout(apiUrl(`/api/feed?${params}`));
      if (!res.ok) return;
      const data = await res.json() as FeedResponse;
      let fresh = filterExpired(data.posts ?? []);
      // Straight to the top of the feed, so in Discover only what has a photo.
      if (isBlend) fresh = splitLocal(fresh, user)[0].filter(p => photoOf(p));
      else fresh = photosFirst(fresh);
      if (!fresh.length) return;
      setPosts(prev => {
        // The refresh is the SERVER's current, correctly-ranked first page, so it
        // replaces the head of the list rather than being appended behind it.
        //
        // Appending was a real bug: a returning user opening a city they'd looked
        // at before saw the stale cached order pinned at the top — in testing,
        // Barcelona sightseeing led with two events dated 2027 while the fresh
        // response (Virreina Palace, Via Sepulcral Romana) sat further down.
        // Anything the user has already scrolled past keeps its place below.
        const combined = mergeUnique(fresh, prev);
        if (combined.length === prev.length && combined[0]?.id === prev[0]?.id) return prev;
        const merged = filterExpired(combined);
        writeCache(city, category, merged, pageRef.current, radiusTierRef.current);
        return merged;
      });
    } catch { /* silent */ } finally {
      inFlightRef.current = false;
    }
  }

  // ── Tourism blend: events promoted on the city's official tourism websites ─
  // Fires once per city alongside the first event fetch; results merge in as
  // they arrive so festivals/markets from tourism boards appear in the feed.
  const TOURISM_CATS = new Set(['events', 'music', 'sports', 'art', 'food', 'lifestyle', 'community', 'discover']);

  function fetchTourismEvents(city: string, loc: LocationState | null, category: string) {
    if (!TOURISM_CATS.has(category) || tourismFetchedRef.current.has(city)) return;
    tourismFetchedRef.current.add(city);

    const params = `${buildParams(loc, 'events', 0, localTier(loc), DAYS_TIERS[0])}&source=tourism&count=6`;
    fetchWithTimeout(apiUrl(`/api/events?${params}`))
      .then(res => (res.ok ? res.json() : null))
      .then((data: { posts?: Post[] } | null) => {
        // A tourism board promotes its whole region; only its own town's events
        // join the stream now, the rest wait their turn with the other towns.
        const [tourismPosts, away] = splitLocal(filterExpired(data?.posts ?? []), userPlace(loc));
        heldRef.current.push(...away);
        if (!tourismPosts.length) return;
        setPosts(prev => {
          const merged = mergeUnique(prev, tourismPosts);
          if (merged === prev) return prev;
          writeCache(city, categoryRef.current, merged, pageRef.current, radiusTierRef.current);
          return merged;
        });
      })
      .catch(() => { tourismFetchedRef.current.delete(city); });
  }

  // ── Paid sponsored posts: geo-targeted partners for THIS city ──────────────
  // Fetched once per city; injected a couple of slots into the feed so locals
  // see the businesses paying to reach them.
  function fetchSponsored(city: string) {
    if (!city || sponsoredFetchedRef.current.has(city)) return;
    sponsoredFetchedRef.current.add(city);
    fetchWithTimeout(apiUrl(`/api/sponsored?city=${encodeURIComponent(city)}`))
      .then(res => (res.ok ? res.json() : null))
      .then((data: { posts?: Post[] } | null) => {
        const sp = data?.posts ?? [];
        if (!sp.length) return;
        setPosts(prev => {
          const ids = new Set(prev.map(p => p.id));
          const fresh = sp.filter(p => !ids.has(p.id));
          if (!fresh.length) return prev;
          const merged = [...prev];
          merged.splice(Math.min(2, merged.length), 0, ...fresh);
          return merged;
        });
      })
      .catch(() => { sponsoredFetchedRef.current.delete(city); });
  }

  // Coordinates rounded to ~100m so nearby users share the same edge-cache
  // entry. With no location at all, params are omitted entirely — the server
  // falls back to IP geolocation (free Vercel headers).
  function buildParams(loc: LocationState | null, category: string, page: number, radius: number, days: number, quick = false): string {
    const p = new URLSearchParams({
      page:     page.toString(),
      radius:   radius.toString(),
      days:     days.toString(),
      count:    String(PAGE_COUNT),
      category,
    });
    if (loc) {
      p.set('city',    loc.city);
      p.set('country', loc.country);
      p.set('lat',     loc.lat.toFixed(3));
      p.set('lng',     loc.lng.toFixed(3));
    }
    // A hand-picked city means the user is planning a visit, not standing in it.
    // The server ranks notable-over-near for those, so "where to eat in
    // Barcelona" stops answering with the nearest McDonald's.
    if (isManualLocation()) p.set('visiting', '1');
    // The endless Discover stream asks for whatever is ready now (see the
    // quick note in the feed route) rather than waiting on the slowest source.
    if (quick) p.set('quick', '1');
    return p.toString();
  }

  // A throttled request (HTTP 429) is a reason to WAIT, never a sign that a
  // category is empty. Treating it as empty is how one burst over the rate limit
  // ended the whole feed in a second (measured 2026-11-12): every category and
  // every ring was "exhausted" by refusals. The hook remembers until when.
  function readPage(res: Response): Promise<FeedResponse | null> | null {
    if (res.status === 429) {
      const ra = Number(res.headers.get('Retry-After'));
      rateLimitedUntilRef.current = Date.now() + (Number.isFinite(ra) && ra > 0 ? Math.min(ra, 60) * 1000 : 15_000);
      return null;
    }
    return res.ok ? (res.json() as Promise<FeedResponse>) : null;
  }

  // Fetch a feed page, preferring the prefetch buffer; always warms the next page.
  //
  // `onPartial` opts into the streaming response, which only pays off on a cold
  // compute — so callers pass it for the FIRST page a user is waiting on, and
  // leave it off for prefetch and pagination, where the result is buffered
  // out of sight anyway and a plain JSON body is cheaper.
  function fetchFeedPage(
    loc: LocationState | null, category: string, page: number, radius: number, days: number,
    onPartial?: (posts: Post[]) => void, quick = false,
  ): Promise<FeedResponse | null> {
    const params = buildParams(loc, category, page, radius, days, quick);
    const direct = () => fetchWithTimeout(apiUrl(`/api/feed?${params}`)).then(readPage).catch(() => null);
    const buffered = prefetchRef.current.get(params);
    if (buffered) {
      prefetchRef.current.delete(params);
      // A prefetch that failed (throttled, timed out) is asked again rather
      // than read as "nothing here".
      return buffered.then(r => r ?? direct());
    }
    if (onPartial) return streamFeed(apiUrl(`/api/feed?${params}&stream=1`), onPartial);
    return direct();
  }

  function prefetchNextPage(loc: LocationState | null, category: string, page: number, radius: number, days: number, quick = false) {
    const params = buildParams(loc, category, page, radius, days, quick);
    if (prefetchRef.current.has(params)) return;
    if (prefetchRef.current.size > 16) prefetchRef.current.clear();
    prefetchRef.current.set(
      params,
      fetchWithTimeout(apiUrl(`/api/feed?${params}`))
        .then(readPage)
        .catch(() => null)
    );
  }

  // ── Discover blend, local-first ────────────────────────────────────────────
  // Phase "city": every category, page after page, at a radius that holds the
  // user's own town — until each category says it has nothing more. Anything
  // that comes back from a neighbouring town is set aside, not shown, so the
  // user scrolls through ALL of their own town before a single neighbour.
  //
  // Phase "nearby": the set-aside posts first (nearest town first), then the
  // same rotation over widening rings. Each page is sorted by distance before
  // it is appended, so the closer towns come first without anything already on
  // screen ever being reshuffled.
  //
  // One fetchMore() keeps going until it has added a handful of posts (or spent
  // its request budget), so a run of empty categories can't leave the feed
  // looking finished when it isn't.
  function userPlace(loc: LocationState | null): UserPlace | null {
    if (!loc?.city || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) return null;
    return { city: loc.city, lat: loc.lat, lng: loc.lng, localKm: loc.localKm, kind: loc.kind };
  }

  function nearbyRings(loc: LocationState | null): number[] {
    // A metro's own ring (22 km) already IS its city phase; a town widens from
    // its geocoder ring (16 km) — the band where its neighbours live.
    if (isMetro({ localKm: loc?.localKm })) return [45, 100, 200];
    // A village's bundle already reaches ~12 km, so its first ring is wider.
    return [loc?.kind === 'village' ? 25 : localTier(loc), 45, 100, 200];
  }

  function blendRadius(loc: LocationState | null): number {
    if (phaseRef.current === 'city') {
      const user = userPlace(loc);
      return user ? cityFetchRadiusKm(user) : localTier(loc);
    }
    const rings = nearbyRings(loc);
    return rings[Math.min(ringRef.current, rings.length - 1)];
  }

  function resetBlend() {
    phaseRef.current = 'city';
    ringRef.current = 0;
    catPageRef.current = new Map();
    catDoneRef.current = new Set();
    rotRef.current = 0;
    heldRef.current = [];
    lateRef.current = [];
  }

  /** The next category with something left in this phase, rotating. */
  function nextBlendCategory(advance: boolean, skip = 0): string | null {
    let seen = 0;
    const cats = blendCategoriesFor(locationRef.current);
    for (let k = 0; k < cats.length; k++) {
      const i = (rotRef.current + k) % cats.length;
      const c = cats[i];
      if (catDoneRef.current.has(c)) continue;
      if (seen++ < skip) continue;
      if (advance) rotRef.current = (i + 1) % cats.length;
      return c;
    }
    return null;
  }

  /** Append posts the user doesn't have yet; returns how many were new. */
  function appendBlend(fresh: Post[], city: string): number {
    if (fresh.length === 0) return 0;
    const before = postsRef.current;
    const merged = mergeUnique(before, fresh);
    const added = merged.length - before.length;
    if (added > 0) {
      postsRef.current = merged;
      setPosts(prev => {
        const next = mergeUnique(prev, fresh);
        writeCache(city, 'discover', next, 0, 0);
        return next;
      });
    }
    return added;
  }

  /** Append the ones with a photo now, keep the others for the end of the phase. */
  function appendPictured(fresh: Post[], city: string): number {
    lateRef.current.push(...fresh.filter(p => !photoOf(p)));
    return appendBlend(fresh.filter(p => photoOf(p)), city);
  }

  /** Show the ones that were kept back. */
  function releaseLate(city: string): number {
    const late = lateRef.current;
    lateRef.current = [];
    return appendBlend(late, city);
  }

  /** The first new posts of a load that opened on the saved feed. */
  function replaceSaved(head: Post[], city: string): number {
    const fresh = mergeUnique([], head);
    if (fresh.length === 0) return 0;   // offline or empty: the saved feed stays
    showingSavedRef.current = false;
    if (!canReorder()) return appendBlend(fresh, city);
    const saved = savedIdsRef.current;
    postsRef.current = fresh;
    setPosts(prev => {
      // Partner and tourism posts may have joined meanwhile: they are not saved ones.
      const joined = prev.filter(p => !saved.has(p.id));
      const next = mergeUnique(fresh, joined.filter(p => !p.isSponsored));
      const paid = joined.filter(p => p.isSponsored);
      const merged = paid.length ? [...next.slice(0, 2), ...paid, ...next.slice(2)] : next;
      writeCache(city, 'discover', merged, 0, 0);
      return merged;
    });
    return fresh.length;
  }

  /** Move to the next phase/ring. Returns how many posts that released, or -1
   *  when there is nowhere left to go. */
  function advanceBlend(loc: LocationState | null, city: string): number {
    // The end of a phase: first what it kept back, and the next one after that.
    const late = releaseLate(city);
    if (late > 0) return late;
    if (phaseRef.current === 'city') {
      phaseRef.current = 'nearby';
      ringRef.current = 0;
    } else if (ringRef.current < nearbyRings(loc).length - 1) {
      ringRef.current += 1;
    } else {
      return -1;
    }
    catPageRef.current = new Map();
    catDoneRef.current = new Set();
    rotRef.current = 0;
    if (nearbyStartRef.current === null) {
      nearbyStartRef.current = postsRef.current.length;
      setNearbyStartIndex(postsRef.current.length);
    }
    const user = userPlace(loc);
    const held = heldRef.current;
    heldRef.current = [];
    return appendPictured(user ? byDistance(held, user) : held, city);
  }

  async function fetchBlend(loc: LocationState | null, city: string, gen: number) {
    const user = userPlace(loc);
    const days = DAYS_TIERS[DAYS_TIERS.length - 1];
    let added = 0;
    let requests = 0;
    while (added < BLEND_MIN_NEW && requests < BLEND_MAX_REQUESTS) {
      // Throttled: wait it out (bounded) and carry on, instead of ending.
      const wait = rateLimitedUntilRef.current - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, Math.min(wait, 20_000)));
      // Superseded by a reset while waiting or loading: stop quietly.
      if (gen !== genRef.current) return;

      // A few categories at once, each shown the moment it answers — so a fast
      // one (restaurants straight from the database) is on screen while a slow
      // one (a cold events search) is still being looked up.
      const batch: string[] = [];
      while (batch.length < BLEND_PARALLEL) {
        const c = nextBlendCategory(true);
        if (!c || batch.includes(c)) break;
        batch.push(c);
      }
      if (batch.length === 0) {
        const released = advanceBlend(loc, city);
        if (released < 0) { setHasMore(false); return; }
        added += released;
        continue;
      }
      const radius = blendRadius(loc);
      const phase = phaseRef.current;
      requests += batch.length;
      const replacing = showingSavedRef.current;
      const head: Post[] = [];
      await Promise.all(batch.map(async cat => {
        const page = catPageRef.current.get(cat) ?? 0;
        const data = await fetchFeedPage(loc, cat, page, radius, days, undefined, true);
        if (gen !== genRef.current || phaseRef.current !== phase) return;
        // No answer (timeout / offline) — move on rather than retry: the next
        // ring asks this category again anyway, and a retry here would cost the
        // user another full timeout.
        if (!data) {
          // Throttled → leave the category open; it is asked again after the
          // pause. Anything else (timeout, offline) → move on rather than
          // retry, since the next ring asks this category again anyway.
          if (Date.now() >= rateLimitedUntilRef.current) catDoneRef.current.add(cat);
          return;
        }
        catPageRef.current.set(cat, page + 1);
        const got = filterExpired(data.posts ?? []);
        if (got.length === 0 || data.hasMore === false || page + 1 >= BLEND_MAX_PAGES) catDoneRef.current.add(cat);

        const [local, away] = splitLocal(got, user);
        if (phase === 'city') {
          heldRef.current.push(...away);
          // Nova Brain ranks each page ONCE, as it arrives, and it is appended
          // in that order. Re-ranking the whole list on every new page (what
          // the feed used to do) moved cards the user was already looking at.
          const ranked = ownVillageFirst(rankPosts(local, loc?.localKm ?? 20), user);
          if (replacing) {   // swapped in together, once
            head.push(...ranked.filter(p => photoOf(p)));
            lateRef.current.push(...ranked.filter(p => !photoOf(p)));
          } else added += appendPictured(ranked, city);
        } else {
          // Own-town posts were already shown in the city phase; a ring page
          // only contributes the towns around it.
          added += appendPictured(user ? byDistance(away, user) : away, city);
        }
      }));
      if (gen !== genRef.current) return;
      if (replacing) added += replaceSaved(head, city);

      // Warm the next batch of this phase, so the next call is usually answered
      // from the buffer instead of the network.
      for (let skip = 0; skip < BLEND_PARALLEL; skip++) {
        const nc = nextBlendCategory(false, skip);
        if (nc) prefetchNextPage(loc, nc, catPageRef.current.get(nc) ?? 0, radius, days, true);
      }
    }
    // Nothing with a photo yet: better the others now than an empty screen.
    if (postsRef.current.length === 0) releaseLate(city);
    setHasMore(true);
  }

  // ── fetchMore: paginate; expand radius, then date window, when exhausted ──
  const fetchMore = useCallback(async (category?: string) => {
    if (inFlightRef.current) return;
    // Which load this is. reset() starts a new one; a superseded run must
    // neither add posts nor release the in-flight lock the new run holds.
    const gen = genRef.current;
    inFlightRef.current = true;
    setLoading(true);

    const cat = category ?? 'events';
    categoryRef.current = cat;

    const city   = location?.city || 'nearby';
    // Tier 0 = the place's adaptive local ring (district for a town, metro for a
    // city); deeper tiers expand outward to nearby towns and beyond.
    const radius = radiusTierRef.current === 0
      ? localTier(location)
      : (RADIUS_TIERS[radiusTierRef.current] ?? RADIUS_TIERS[RADIUS_TIERS.length - 1]);
    const days   = DAYS_TIERS[daysTierRef.current] ?? DAYS_TIERS[DAYS_TIERS.length - 1];

    // ── Discover BLEND: own town first — all of it — then the towns around it ──
    if (pageRef.current === 0 && location?.city) showSaved(location.city, cat);
    if (cat === 'discover') {
      if (blendStepRef.current === 0 && location?.city) {
        fetchTourismEvents(location.city, location, 'events');
        fetchSponsored(location.city);
      }
      blendStepRef.current += 1;
      try {
        await fetchBlend(location, city, gen);
      } catch (err) {
        console.error('[useAIFeed/blend]', err);
      } finally {
        if (gen === genRef.current) {
          setLoading(false);
          inFlightRef.current = false;
        }
      }
      return;
    }

    // First page for this city → also pull tourism-board events in parallel
    if (pageRef.current === 0 && location?.city) fetchTourismEvents(location.city, location, cat);

    const merge = (newPosts: Post[], nextPage: number) => {
      const swap = showingSavedRef.current && canReorder();
      showingSavedRef.current = false;
      setPosts(shown => {
        const prev = swap ? shown.filter(p => !savedIdsRef.current.has(p.id)) : shown;
        // mergeUpgrade, not mergeUnique: on a streamed first page these same
        // posts are already on screen without their photos, and a plain unique
        // merge would treat the finished versions as duplicates and drop them.
        const merged = mergeUpgrade(prev, newPosts);
        // First time we append results from an EXPANDED radius (beyond the
        // city), remember where the "nearby towns" section begins.
        if (radiusTierRef.current > 0 && nearbyStartRef.current === null && prev.length > 0 && merged.length > prev.length) {
          nearbyStartRef.current = prev.length;
          setNearbyStartIndex(prev.length);
        }
        writeCache(city, cat, merged, nextPage, radiusTierRef.current);
        return merged;
      });
    };

    try {
      // Stream the first page only. That is the one a user actually waits on,
      // and the one that can be a cold ~20s compute; later pages are prefetched
      // long before they're needed, so streaming them would buy nothing.
      const streamFirstPage = pageRef.current === 0
        ? (partial: Post[]) => {
            if (gen !== genRef.current || showingSavedRef.current) return;
            const fresh = photosFirst(filterExpired(partial));
            if (fresh.length === 0) return;
            // Paint immediately. Deliberately no writeCache here: these cards
            // have no photos yet, and persisting them would make the NEXT cold
            // open restore a photoless feed from localStorage. The final merge
            // below caches the finished version.
            setPosts(prev => mergeUpgrade(prev, fresh));
            setEmptyReason(null);
          }
        : undefined;

      const data = await fetchFeedPage(location, cat, pageRef.current, radius, days, streamFirstPage);
      // Throttled: keep the page and radius as they are and try again on the
      // next scroll, instead of reading the refusal as "nothing here" and
      // widening the radius past the user's own town.
      if (!data && Date.now() < rateLimitedUntilRef.current) return;
      if (gen !== genRef.current) return;
      const newPosts = photosFirst(filterExpired(data?.posts ?? []));
      const apiHasMore = data?.hasMore !== false;
      // Remember WHY a page was empty (e.g. the places service was unreachable)
      // so the empty state can be honest and offer a retry.
      setEmptyReason(newPosts.length === 0 ? (data?.reason ?? null) : null);

      if (newPosts.length > 0) {
        merge(newPosts, pageRef.current + 1);
        pageRef.current += 1;
        setHasMore(true);
        // Warm the next TWO pages so the user has a deep buffer and almost never
        // sees a loading spinner while scrolling.
        prefetchNextPage(location, cat, pageRef.current, radius, days);
        prefetchNextPage(location, cat, pageRef.current + 1, radius, days);
        if (!apiHasMore) {
          // This source chain is ending — line up the next expansion tier
          if (radiusTierRef.current < RADIUS_TIERS.length - 1) {
            radiusTierRef.current += 1;
            pageRef.current = 0;
          } else if (daysTierRef.current < DAYS_TIERS.length - 1) {
            daysTierRef.current += 1;
            pageRef.current = 0;
          }
        }
        return;
      }

      // Page came back empty → expand radius, then the date window
      if (radiusTierRef.current < RADIUS_TIERS.length - 1) {
        radiusTierRef.current += 1;
        pageRef.current = 0;
      } else if (daysTierRef.current < DAYS_TIERS.length - 1) {
        daysTierRef.current += 1;
        pageRef.current = 0;
      } else {
        setHasMore(false);
        return;
      }

      const expanded = await fetchFeedPage(
        location, cat, 0,
        RADIUS_TIERS[radiusTierRef.current], DAYS_TIERS[daysTierRef.current]
      );
      if (gen !== genRef.current) return;
      const expandedPosts = photosFirst(filterExpired(expanded?.posts ?? []));
      if (expandedPosts.length > 0) {
        merge(expandedPosts, 1);
        pageRef.current = 1;
        setHasMore(true);
      } else {
        setHasMore(false);
      }
    } catch (err) {
      console.error('[useAIFeed]', err);
    } finally {
      if (gen === genRef.current) {
        setLoading(false);
        inFlightRef.current = false;
      }
    }
  }, [location]);

  // ── reset: clear everything for a tab/location switch ────────────────────
  const reset = useCallback(() => {
    setPosts([]);
    pageRef.current       = 0;
    radiusTierRef.current = 0;
    daysTierRef.current   = 0;
    setHasMore(true);
    genRef.current       += 1;
    inFlightRef.current   = false;
    setLoading(false);
    showingSavedRef.current = false;
    blendStepRef.current  = 0;
    resetBlend();
    postsRef.current      = [];
    nearbyStartRef.current = null;
    setNearbyStartIndex(null);
    setEmptyReason(null);
    prefetchRef.current.clear();
    tourismFetchedRef.current.clear();
    sponsoredFetchedRef.current.clear();
  }, []);

  // ── Live location ──────────────────────────────────────────────────────────
  // Moving within the same city doesn't reload the feed (a new CITY still does,
  // above) — but after a real move the server is asked again for the user's
  // new spot, and its fresh, re-ranked first page goes to the top.
  const refreshAnchorRef = useRef<{ city: string; lat: number; lng: number } | null>(null);
  const latKey = coarse(location?.lat, 3);
  const lngKey = coarse(location?.lng, 3);
  useEffect(() => {
    const loc = locationRef.current;
    if (!loc?.city || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) return;
    const anchor = refreshAnchorRef.current;
    if (!anchor || anchor.city !== loc.city) {
      refreshAnchorRef.current = { city: loc.city, lat: loc.lat, lng: loc.lng };
      return;
    }
    if (metresBetween(anchor, loc) < FEED_REFRESH_MOVE_M) return;
    refreshAnchorRef.current = { city: loc.city, lat: loc.lat, lng: loc.lng };
    void silentRefresh(loc.city, loc, categoryRef.current);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latKey, lngKey, location?.city]);

  // …and between those refreshes every card's distance is measured from where
  // the user is standing now, so labels, the local/nearby split and the
  // ranker's proximity signal all follow them as they move.
  const livePosts = useMemo(
    () => restampDistances(posts, location?.lat, location?.lng),
  // eslint-disable-next-line react-hooks/exhaustive-deps
    [posts, latKey, lngKey],
  );

  return { posts: livePosts, loading, hasMore, fetchMore, reset, nearbyStartIndex, emptyReason };
}
