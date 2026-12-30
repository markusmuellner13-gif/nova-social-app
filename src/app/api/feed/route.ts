import { NextRequest, NextResponse, after } from 'next/server';
import { ApiPost, dedupePosts, dropExpired, withDistance, haversineKm } from '@/lib/sources/shared';
import { finalizePhotos } from '@/lib/sources/venuePhoto';
import { resolveRequestGeo } from '@/lib/sources/geocode';
import { fetchTicketmaster, tmEventToPost, TM_CATEGORY_MAP } from '@/lib/sources/ticketmaster';
import { fetchEventbriteEvents } from '@/lib/sources/eventbrite';
import { fetchOverpassPlaces, overpassToPost } from '@/lib/sources/osm';
import { fetchWikipediaNearby, fetchWikipediaSummary, wikiToPost, isWorthSightseeing, isSettlementArticle } from '@/lib/sources/wikipedia';
import { fetchSeatGeekEvents } from '@/lib/sources/seatgeek';
import { crawlCityEvents } from '@/lib/sources/webCrawler';
import { fetchEventfrogEvents, inEventfrogArea } from '@/lib/sources/eventfrog';
import { recordTownVisit } from '@/lib/brain/towns';
import { eventsCacheKey, cacheTtl, cacheGet, cacheSet } from '@/lib/serverCache';
import { withoutAdultOnly } from '@/lib/adultOnly';
import { dbReadEnabled, queryEventsNear, queryEventsByCountry } from '@/lib/eventsDb';
import { logSourceError } from '@/lib/sourceBreaker';
import { recordDemand } from '@/lib/demand';
import { assessQuality, qualityFloorFor } from '@/lib/brain/quality';
import { mergeDuplicates, nextOfEach } from '@/lib/brain/curator';
import { persistInBackground, persistFeedResults } from '@/lib/brain/persist';
import { rankForVisitor } from '@/lib/brain/prominence';

export const maxDuration = 60;

// Coordinates are rounded client-side (~100m), so identical-area requests hit
// the same edge-cache entry. Events stay fresh (4 min), places cache longer.
const EVENT_CACHE = { 'Cache-Control': 'public, s-maxage=240, stale-while-revalidate=900' };
const PLACE_CACHE = { 'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600' };

// Pages answered from Redis or our database: the browser keeps nothing, but the
// CDN next to the visitor holds the page for a minute and then refreshes it behind
// the scenes, so opening the app again does not cross Europe for the same cards.
// Not for the crons, which must always reach the function.
function fastHeaders(source: 'HIT' | 'DB', internal: boolean): Record<string, string> {
  return {
    'Cache-Control': 'no-store', 'x-nova-cache': source,
    ...(internal ? {} : { 'Vercel-CDN-Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300' }),
  };
}

const VALID_CATEGORIES = new Set([
  'events','music','sports','art','fitness','food',
  'sightseeing','lifestyle','discover','shops','venues','community',
  'restaurants','hotels','rentals','travel','tech','pets','fashion','outdoors','snow',
]);

// Categories served purely by OpenStreetMap places (no ticketed-event side) —
// these take the fast single-source path.
const OSM_CATEGORIES = new Set(['shops','venues','restaurants','hotels','rentals','pets','fashion','lifestyle','outdoors','snow']);

// Categories that have BOTH events (Ticketmaster/Eventbrite/SeatGeek) AND real
// places (OSM): we blend them so the feed mixes "what's on" with "where to go",
// and — crucially — a small town with no ticketed events still fills up with its
// real museums, churches, clubs, gyms, markets and parks. All free, no LLM.
const OSM_BLEND_CATEGORIES = new Set(['events','art','community','music','fitness','sports','travel','sightseeing']);

// Eventbrite vertical exists for these (see EB_CATEGORY_SLUGS)
const EB_CATEGORIES = new Set([
  'events','music','food','restaurants','sports','fitness','art','tech',
  'community','fashion','lifestyle','travel','sightseeing','discover',
]);

const SG_CATEGORIES = new Set(['events','music','sports','art','discover']);

// Eventfrog's own categories map onto these (see EVENTFROG_CATEGORY).
const EF_CATEGORIES = new Set(['events','music','sports','art','food','community','fitness','discover']);


// ─────────────────────────────────────────────────────────────────────────────
// Per-source fetchers, each returning a (possibly empty) list of posts
// ─────────────────────────────────────────────────────────────────────────────

async function ticketmasterPosts(
  lat: number, lng: number, city: string, category: string, page: number,
  radius: number, count: number, days: number, tmKey: string
): Promise<{ posts: ApiPost[]; hasMore: boolean }> {
  // Smart radius: expand automatically when the local area is sparse
  let { events, totalPages } = await fetchTicketmaster(lat, lng, category, page, radius, tmKey, days);
  if (events.length < 4 && radius <= 25) {
    const exp = await fetchTicketmaster(lat, lng, category, page, 75, tmKey, days).catch(() => ({ events: [], totalPages: 0 }));
    if (exp.events.length > events.length) { events = exp.events; totalPages = exp.totalPages; }
  }
  if (events.length < 4 && radius <= 75) {
    const exp = await fetchTicketmaster(lat, lng, category, page, 150, tmKey, days).catch(() => ({ events: [], totalPages: 0 }));
    if (exp.events.length > events.length) { events = exp.events; totalPages = exp.totalPages; }
  }
  if (events.length === 0) return { posts: [], hasMore: false };

  return {
    posts: events.map(ev => tmEventToPost(ev, `${ev.name} at ${ev._embedded?.venues?.[0]?.name ?? city}.`, city)),
    hasMore: page < totalPages - 1,
  };
}

async function osmPosts(
  lat: number, lng: number, city: string, requestedCat: string, page: number,
  radius: number, count: number
): Promise<{ posts: ApiPost[]; hasMore: boolean }> {
  // 'food' rides on the restaurants query but keeps its own category label
  const osmCat = requestedCat === 'food' ? 'restaurants' : requestedCat;
  const radiusM = Math.min(radius * 1000, 12000);
  const elements = await fetchOverpassPlaces(lat, lng, osmCat, radiusM);
  const pageEls = elements.slice(page * count, page * count + count);
  if (pageEls.length === 0) return { posts: [], hasMore: false };

  // Descriptions are written for free from each place's own OSM tags inside
  // overpassToPost (no LLM, no credits) — we pass '' so it self-describes.
  //
  // The real-photo lookup (OSM tag → Commons → Google Places → the venue's own
  // og:image) now runs for the WHOLE page, not just the first ten. It used to be
  // capped because the rest could fall back to a stock photo; they can't any
  // more, and a place with no photo is a worse card than one extra request. The
  // lookups run in parallel and every step is individually time-boxed, so wall
  // time is unchanged — only the outbound request count grows, and Places stays
  // behind its daily budget cap.
  const posts = await Promise.all(
    pageEls.map(el => overpassToPost(el, city, requestedCat, '', /* tryRealPhoto */ true))
  );
  return { posts, hasMore: (page + 1) * count < elements.length };
}

async function wikipediaPosts(
  lat: number, lng: number, city: string, page: number, radius: number, count: number
): Promise<{ posts: ApiPost[]; hasMore: boolean }> {
  // Each ~50-result search serves 3 pages; deeper pages shift the search
  // centre outward in a ring so sightseeing never runs dry
  const PAGES_PER_RING = 3;
  const ring = Math.floor(page / PAGES_PER_RING);
  const offset = (page % PAGES_PER_RING) * count;

  const radiusM = Math.min(radius * 1000, 10000);
  const nearby = await fetchWikipediaNearby(lat, lng, radiusM, ring, city);
  const pagePOIs = nearby.slice(offset, offset + count);
  if (pagePOIs.length === 0) return { posts: [], hasMore: ring < 8 };

  const rawSummaries = await Promise.all(pagePOIs.map(p => fetchWikipediaSummary(p.title)));
  // Drop articles that are really about a neighbouring village/town (their own
  // summary says "municipality/village in…") — not sights. Reliable signal that
  // the bare title can't give us.
  const kept = pagePOIs
    .map((poi, i) => ({ poi, summary: rawSummaries[i] }))
    .filter(({ summary }) => !isSettlementArticle(summary?.description));
  if (kept.length === 0) return { posts: [], hasMore: offset + count < nearby.length || ring < 8 };

  const keptPOIs   = kept.map(k => k.poi);
  const summaries  = kept.map(k => k.summary);
  const posts = await Promise.all(keptPOIs.map((poi, i) =>
    wikiToPost(poi, summaries[i], (summaries[i]?.extract ?? `${poi.title} is a landmark near ${city}.`).slice(0, 300), city)
  ));
  return { posts, hasMore: offset + count < nearby.length || ring < 8 };
}

// ─────────────────────────────────────────────────────────────────────────────
// Ranking: upcoming events soonest-first (near beats far on the same day),
// places nearest-first, then interleave so the feed mixes events and places.
// ─────────────────────────────────────────────────────────────────────────────

// Categories where the user is asking "what should I SEE here?" — the answer is
// the cathedral, the palace, the museum, not a dated walking tour that happens
// to be filed under sightseeing. Eventbrite lists a lot of guided tours, and
// because they carry a date they used to outrank every actual landmark, so the
// Sightseeing tab opened on tours rather than sights. These categories lead with
// places and keep the dated experiences underneath.
const PLACES_FIRST = new Set(['sightseeing', 'travel']);

/**
 * Places for this area from our own database.
 *
 * Returns null when we don't hold enough to serve a good page, so the caller
 * falls through to a live fetch. Only genuinely LOCAL rows count: a town must
 * not be handed a bigger neighbour's restaurants just because they're in the
 * table. Events filed under a place category by older ingest sweeps are dropped.
 */
async function placesFromDb(
  category: string, lat: number, lng: number, radius: number,
  count: number, page: number, visiting: boolean, photoBudgetMs: number, exact = false
): Promise<{ posts: ApiPost[]; hasMore: boolean; sufficient: boolean } | null> {
  if (!dbReadEnabled || (!lat && !lng)) return null;
  try {
    const rows = await queryEventsNear({
      lat, lng, radiusKm: Math.max(radius, 25), category,
      afterIso: new Date().toISOString(), limit: count * 2, offset: page * count, exact,
    });
    const places = mergeDuplicates(rows.filter(p => !p.isEvent)).merged;
    if (places.length === 0) return null;

    const nearest = Math.min(...places.map(p =>
      haversineKm(lat, lng, p.location?.lat ?? 0, p.location?.lng ?? 0)));

    let placed = withDistance(places, lat, lng);
    if (visiting) placed = rankForVisitor(placed);

    // "Sufficient" means this is a page in its own right and we can skip the
    // live sources entirely. Below the bar we still hand the rows back: they are
    // real local places, and the streaming path shows them in about a second
    // instead of leaving the screen empty for the twenty that Overpass takes.
    // They are NOT good enough to serve as the whole answer, hence the flag.
    if (places.length < 4 || nearest > 12) {
      // No photo backfill on the seed — it is about to be replaced, and the
      // eventsDb read path has already stripped any stand-in image.
      return { posts: placed.slice(0, count), hasMore: false, sufficient: false };
    }

    return {
      posts: await finalizePhotos(placed.slice(0, count), photoBudgetMs),
      hasMore: places.length > count,
      sufficient: true,
    };
  } catch {
    return null;
  }
}

// How long we wait for the parallel source fan-out before serving what we have.
// The fast APIs (Ticketmaster/Eventbrite/SeatGeek) answer well under 2s; the
// slow ones (Overpass, Wikipedia) can take 25s on a cold area.
const SOURCE_DEADLINE_MS = 8_000;
// …but a fast answer is only better if it's a GOOD answer. If the quick sources
// came back nearly empty we keep waiting, because for a small town the slow
// sources ARE the content — cutting them off to save eight seconds would trade
// the app's whole promise for a snappier empty feed.
const SOURCE_PATIENT_MS = 22_000;
// How long an empty (but successfully computed) page is remembered.
const EMPTY_TTL_S = 300;

// The endless Discover stream (`quick=1`) gives the live map service this long. The
// lookup carries on after the answer and is stored, so the next visit has it.
const QUICK_PLACES_MS = 5_000;

type SourceResult = { source: string; posts: ApiPost[]; hasMore: boolean };

/**
 * Resolve every task, but stop waiting once we have enough to serve.
 *
 * Unfinished tasks are NOT cancelled — they keep running and populate the Redis
 * and DB caches, so nothing they found is lost; they simply stop blocking this
 * response. `enough` is the point at which more results stop being worth more
 * waiting.
 */
async function settleWithDeadline(
  tasks: Promise<SourceResult>[], ms: number, enough = 0, patientMs = ms
): Promise<SourceResult[]> {
  if (tasks.length === 0) return [];
  const done: SourceResult[] = [];
  let settled = 0;
  const pending = tasks.map(t =>
    t.then(r => { done.push(r); }).catch(() => { /* per-task catch already logs */ })
      .finally(() => { settled++; })
  );
  const all = Promise.all(pending);

  const count = () => done.reduce((n, r) => n + r.posts.length, 0);
  const deadline = new Promise<void>(resolve => setTimeout(resolve, ms));
  await Promise.race([all, deadline]);

  // Everything finished, or we already have plenty — serve now.
  if (settled === tasks.length || count() >= enough) return done;

  // Sparse so far: give the slow sources the rest of their budget.
  await Promise.race([
    all,
    new Promise<void>(resolve => setTimeout(resolve, Math.max(0, patientMs - ms))),
  ]);
  return done;
}

function rankAndMix(posts: ApiPost[], count: number, category = ''): ApiPost[] {
  const events = posts.filter(p => p.isEvent)
    .sort((a, b) => {
      const da = a.eventDateRaw ?? '9999';
      const db = b.eventDateRaw ?? '9999';
      if (da !== db) return da < db ? -1 : 1;
      return (a.distanceKm ?? 99999) - (b.distanceKm ?? 99999);
    });
  const places = posts.filter(p => !p.isEvent)
    .sort((a, b) => (a.distanceKm ?? 99999) - (b.distanceKm ?? 99999));

  const mixed: ApiPost[] = [];
  let e = 0, pl = 0;

  if (PLACES_FIRST.has(category)) {
    // 3 sights, then 1 dated experience.
    while (mixed.length < count && (e < events.length || pl < places.length)) {
      for (let k = 0; k < 3 && pl < places.length && mixed.length < count; k++) mixed.push(places[pl++]);
      if (e < events.length && mixed.length < count) mixed.push(events[e++]);
      if (pl >= places.length) while (e < events.length && mixed.length < count) mixed.push(events[e++]);
    }
    return mixed;
  }

  while (mixed.length < count && (e < events.length || pl < places.length)) {
    // 3 events, then 1 place
    for (let k = 0; k < 3 && e < events.length && mixed.length < count; k++) mixed.push(events[e++]);
    if (pl < places.length && mixed.length < count) mixed.push(places[pl++]);
    if (e >= events.length) while (pl < places.length && mixed.length < count) mixed.push(places[pl++]);
  }
  return mixed;
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/feed — one request, every relevant source, deduped + ranked
// ─────────────────────────────────────────────────────────────────────────────

// ── Caching wrapper (#1 ingestion pipeline) ───────────────────────────────────
// Serves from the Redis ingestion cache when warm; on a miss, computes live and
// stores the result so the next users (and the cron warmer) are instant. The
// expensive Ticketmaster/Overpass work runs once per area+category, not
// once per user. No-ops transparently when Upstash isn't configured.
export async function GET(request: NextRequest) {
  // `stream=1` asks for the same feed as NDJSON, delivered in pieces as it is
  // computed rather than in one block at the end. Everything else — the ingest
  // cron, next-page prefetch, /api/events, any external caller — keeps getting
  // the plain JSON body, unchanged.
  if (new URL(request.url).searchParams.get('stream') === '1') return streamFeed(request);
  return resolveFeed(request);
}

// A sink the compute path can push early results into. Called at most once per
// stage, with whatever posts exist at that moment; `null` when nobody is
// streaming, in which case the compute path behaves exactly as it always has.
type PartialSink = (partial: { posts: ApiPost[]; sources: string[] }) => void;

async function resolveFeed(request: NextRequest, onPartial?: PartialSink) {
  const { searchParams } = new URL(request.url);
  const noStore = searchParams.get('fresh') === '1';

  // How long the photo backfill may spend chasing a real picture for posts that
  // arrive without one. A visitor gets a short budget so the feed stays fast;
  // the ingest cron asks for much more, because its result is stored and every
  // later reader gets the photo for free. Clamped so a caller can't stall us.
  const photoBudgetMs = Math.max(0, Math.min(
    20_000, parseInt(searchParams.get('photoBudgetMs') || '3500', 10) || 3500
  ));

  const rawCatKey = searchParams.get('category') ?? 'events';
  // A visitor and a local get different ORDERINGS of the same city, so they must
  // not share a cache entry — otherwise whoever asks first decides what everyone
  // else sees.
  const isVisiting = searchParams.get('visiting') === '1';
  const key = eventsCacheKey({
    category: `${VALID_CATEGORIES.has(rawCatKey) ? rawCatKey : 'events'}${isVisiting ? ':v' : ''}`,
    city:   (searchParams.get('city') || '').slice(0, 60),
    lat:    parseFloat(searchParams.get('lat') || '0'),
    lng:    parseFloat(searchParams.get('lng') || '0'),
    page:   parseInt(searchParams.get('page') || '0', 10),
    radius: parseInt(searchParams.get('radius') || '25', 10),
    source: 'feed',
  });

  // ── Demand ────────────────────────────────────────────────────────────────
  // Recorded BEFORE the cache and DB checks, because demand is "a person asked
  // for this", not "we had to compute it" — a city served instantly from cache
  // is the most popular kind of city, not the least. Fire-and-forget: a counter
  // must never be on the critical path of somebody's feed.
  //
  // Skipped for our own traffic. The ingest cron and the warm cron both DO their
  // work by calling this route, so counting those would be a feedback loop —
  // whatever the sweep refreshed would look popular and would then be refreshed
  // first forever, whether or not a single person ever opened it.
  const isInternal = request.headers.get('x-nova-internal') === '1';
  if (!isInternal) {
    void recordDemand(
      parseFloat(searchParams.get('lat') || '0'),
      parseFloat(searchParams.get('lng') || '0'),
      VALID_CATEGORIES.has(rawCatKey) ? rawCatKey : 'events',
    ).catch(() => { /* best effort */ });
    // …and remember the TOWN, so the ingest sweep learns to fill places that
    // aren't on its hard-coded list (src/lib/brain/towns.ts). First page only:
    // one visit is one visit, not one per page scrolled.
    if ((searchParams.get('page') ?? '0') === '0') {
      void recordTownVisit(
        (searchParams.get('city') || '').slice(0, 60),
        (searchParams.get('country') || '').slice(0, 60),
        parseFloat(searchParams.get('lat') || '0'),
        parseFloat(searchParams.get('lng') || '0'),
      ).catch(() => { /* best effort */ });
    }
  }

  if (!noStore) {
    const cached = await cacheGet<{ posts: unknown[] }>(key);
    // An empty page is only ever stored on purpose (EMPTY_TTL_S, a computed
    // "nothing here"), so it is served like any other hit.
    if (cached && Array.isArray(cached.posts)) {
      return NextResponse.json({ ...cached, posts: withoutAdultOnly(cached.posts) }, {
        headers: cached.posts.length > 0 ? fastHeaders('HIT', isInternal) : { 'Cache-Control': 'no-store', 'x-nova-cache': 'HIT' },
      });
    }

    // ── DB-first: serve from our OWN events DB when it has coverage here ──────
    // Falls through to the live-API compute below if the DB is empty/unconfigured.
    if (dbReadEnabled) {
      try {
        const cat    = VALID_CATEGORIES.has(rawCatKey) ? rawCatKey : 'events';
        const lat    = parseFloat(searchParams.get('lat') || '0');
        const lng    = parseFloat(searchParams.get('lng') || '0');
        const radius = Math.max(1, Math.min(200, parseInt(searchParams.get('radius') || '25', 10)));
        const count  = Math.max(1, Math.min(20, parseInt(searchParams.get('count') || '8', 10)));
        const page   = Math.max(0, parseInt(searchParams.get('page') || '0', 10));
        if (lat || lng) {
          // Read a double-width window per page. The DB still holds the same
          // event from several sources (and, until the legacy crawler copies are
          // cleaned up, several times from one), and merging those on the way
          // out used to leave Vienna with 5–11 cards on a 16-card page. Paging
          // by the RAW window keeps pages contiguous and non-overlapping.
          const rawWindow = count * 2;
          const rawRows = await queryEventsNear({
            lat, lng, radiusKm: radius, category: cat,
            afterIso: new Date().toISOString(), limit: rawWindow, offset: page * rawWindow,
          });
          // "More" is a property of the database, not of what survived the
          // filters below. Basing it on the filtered count told the client
          // Vienna (1,700+ events) had run out after the first page, so the feed
          // stopped scrolling or jumped to a wider radius far too early.
          const rawHasMore = rawRows.length >= rawWindow;
          let dbPosts = rawRows;
          // Sightseeing must be worth seeing — drop any train-station / infra
          // rows ingested by older sweeps so they never lead the feed again.
          if (cat === 'sightseeing') {
            const cityName = searchParams.get('city') || '';
            dbPosts = dbPosts.filter(p => isWorthSightseeing(
              p.organizer || p.user?.name || p.location?.name || '', cityName
            ));
          }
          // For PLACE categories (shops/venues/restaurants/hotels/rentals/food/
          // sightseeing) the live OSM/Wikipedia sources are authoritative and
          // strictly local. Only serve them from the DB when the DB actually has
          // LOCAL coverage — otherwise a small town (Baden) would get a bigger
          // neighbour's places (Wiener Neustadt) from the DB and never fall
          // through to the live data that has its own. Events legitimately come
          // from farther away, so they keep the simple count gate.
          const isPlaceCat = OSM_CATEGORIES.has(cat) || cat === 'food' || cat === 'sightseeing';

          // A place category must serve PLACES. Earlier ingest sweeps stored
          // event rows under place categories (the feed used to blend events
          // into them), so the Venues tab was being served Tokio Hotel and
          // Autechre straight from the DB — the same lie the live path was
          // fixed for, one layer down. Dated events filed under "venues" or
          // "hotels" are dropped here rather than shown.
          if (isPlaceCat && cat !== 'sightseeing') {
            dbPosts = dbPosts.filter(p => !p.isEvent);
          }

          // The DB accumulates the same event across ingest runs and sources.
          // Nova Brain's curator already merges these on the way IN; this
          // catches what earlier sweeps stored before it existed, so nobody
          // sees "Michael Patrick Kelly" three times in one page.
          dbPosts = nextOfEach(mergeDuplicates(dbPosts).merged);

          const nearestKm = dbPosts.length
            ? Math.min(...dbPosts.map(p => haversineKm(lat, lng, p.location?.lat ?? 0, p.location?.lng ?? 0)))
            : Infinity;
          const dbIsLocalEnough = !isPlaceCat || nearestKm <= 12;

          if (dbPosts.length >= 4 && dbIsLocalEnough) {
            // Stamp the user-relative distance so the client can split a small
            // town's own events from a bigger neighbour's (stored distanceKm is
            // relative to the ingest centroid, not this user).
            let dbFinal = withDistance(dbPosts, lat, lng);
            // …then apply the same visitor rule the live path uses. Without this
            // the DB path served Barcelona's restaurants nearest-first even to
            // someone planning a trip — which is how Burger King, McDonald's and
            // KFC ended up leading the list again.
            if (isVisiting) dbFinal = rankForVisitor(dbFinal);
            // Visitors get the cards now; photos that are still missing are looked
            // up after the answer has gone out and go into the cached page. Waiting
            // for them made stored posts take up to 9 seconds.
            const payload = {
              // enforceRealImages guarantees every photo is of its own post's
              // subject, and that no two UNRELATED cards share one.
              posts: await finalizePhotos(dbFinal, isInternal ? photoBudgetMs : 0),
              city: searchParams.get('city') || '',
              country: searchParams.get('country') || '',
              sources: ['db'], hasMore: rawHasMore,
            };
            // Saved after the answer has gone out: nobody waits for a cache write.
            after(async () => {
              const complete = isInternal ? payload : { ...payload, posts: await finalizePhotos(dbFinal, photoBudgetMs) };
              await cacheSet(key, complete, cacheTtl('feed', rawCatKey));
            });
            return NextResponse.json(payload, { headers: fastHeaders('DB', isInternal) });
          }
        }
      } catch { /* DB read failed — fall back to live */ }
    }
  }

  const res = await computeFeed(request, onPartial);
  try {
    const payload = await res.clone().json() as { posts?: unknown[] };
    const got = Array.isArray(payload.posts) ? payload.posts.length : 0;
    // An honest "nothing here" is worth remembering briefly too: computing it
    // costs a cold town up to ~26 s, and without this every visitor paid it
    // again. Short, so new listings still show up soon; never for an outage.
    const reason = (payload as { reason?: string }).reason;
    if (got === 0 && res.status === 200 && reason !== 'places_unavailable' && reason !== 'stream_failed') {
      await cacheSet(key, payload, EMPTY_TTL_S);
    }
    if (got > 0) {
      // A page computed while Overpass was cold or a source was rate-limited
      // comes back thin — and caching it pins that thin page in front of every
      // user for the full TTL. Vienna restaurants sat at 4 cards for hours from
      // exactly this, while a fresh compute returned 16.
      //
      // A short-changed page is still worth serving (better than nothing) but
      // not worth REMEMBERING, so it gets a few minutes instead of hours and
      // the next request recomputes. Full pages cache normally.
      const wanted = Math.max(1, Math.min(20, parseInt(searchParams.get('count') || '8', 10) || 8));
      const thin = got < Math.min(wanted, 8) || res.headers.get('x-nova-photos') === 'pending';
      await cacheSet(key, payload, thin ? 180 : cacheTtl('feed', rawCatKey));
    }
  } catch { /* skip caching non-JSON */ }
  return res;
}

// ── Cold-start streaming ─────────────────────────────────────────────────────
// A warm feed is served from Redis or Postgres in about a second. A COLD one --
// a city nobody has opened yet -- has to wait on Overpass, which measures at
// 19-22s, and then on the photo backfill. All of that used to arrive as a single
// response at the end, so the user watched a spinner for twenty seconds and the
// client's own 22s abort was landing right on top of the answer.
//
// The work is not made faster here; it is made VISIBLE. The response is NDJSON,
// one JSON object per line:
//
//   {"type":"meta",  ...}            immediately, before any upstream call
//   {"type":"posts", "posts":[...]}  0+ times, each time a stage has real posts
//   {"type":"done",  ...}            always last, and always the complete body
//
// The `done` line is byte-for-byte the body the non-streaming route returns, so
// a client may ignore every line before it and behave exactly as it does today.
function streamFeed(request: NextRequest): Response {
  const encoder = new TextEncoder();
  const { searchParams } = new URL(request.url);

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const write = (obj: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n'));
        } catch {
          closed = true; // client hung up; let the compute finish and cache
        }
      };

      // Sent before any network call, so the client can drop its skeleton and
      // name the city it is loading straight away.
      write({
        type: 'meta',
        city:     searchParams.get('city') || '',
        country:  searchParams.get('country') || '',
        category: searchParams.get('category') || 'events',
      });

      try {
        const res  = await resolveFeed(request, partial => write({ type: 'posts', ...partial }));
        const body = await res.json();
        write({ type: 'done', ...body });
      } catch (err) {
        console.error('[feed/stream]', err);
        // The client keys its empty state off `reason`, so failing here must
        // still produce a well-formed terminal line rather than a truncated
        // stream it would have to guess about.
        write({ type: 'done', posts: [], hasMore: false, reason: 'stream_failed' });
      } finally {
        closed = true;
        try { controller.close(); } catch { /* already closed */ }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type':  'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      // Without this a proxy may buffer the whole body and hand it over in one
      // piece at the end -- which is precisely the behaviour being fixed.
      'X-Accel-Buffering': 'no',
    },
  });
}

async function computeFeed(request: NextRequest, onPartial?: PartialSink) {
  const { searchParams } = new URL(request.url);

  // The ingest and warm crons fetch this route to do their work. They upsert
  // what they get themselves, so the write-through persists below are skipped
  // for them — see the notes at each call site.
  const isInternal = request.headers.get('x-nova-internal') === '1';

  const cityParam    = (searchParams.get('city')    ?? '').slice(0, 100).replace(/[<>'"\\]/g, '');
  const countryParam = (searchParams.get('country') ?? '').slice(0, 100).replace(/[<>'"\\]/g, '');
  const page    = Math.max(0, Math.min(30, parseInt(searchParams.get('page')   || '0',  10)));
  const radius  = Math.max(1, Math.min(200, parseInt(searchParams.get('radius') || '25', 10)));
  const count   = Math.max(1, Math.min(20, parseInt(searchParams.get('count')  || '8',  10)));
  const days    = Math.max(7, Math.min(180, parseInt(searchParams.get('days')  || '60', 10)));
  const rawCat  = searchParams.get('category') ?? 'events';
  const category = VALID_CATEGORIES.has(rawCat) ? rawCat : 'events';
  // Set by the client when the city was hand-picked in the City Explorer rather
  // than resolved from GPS — i.e. the user is planning a visit, not standing
  // there. It changes what "best" means: notable over near.
  const visiting = searchParams.get('visiting') === '1';
  // See the note on the same parse in GET — a visitor gets a short photo-backfill
  // budget, the ingest cron asks for a long one because its result is stored.
  const photoBudgetMs = Math.max(0, Math.min(
    20_000, parseInt(searchParams.get('photoBudgetMs') || '3500', 10) || 3500
  ));

  // Explicit coords → IP geolocation (free Vercel headers) → Vienna default;
  // plus the city guard so posts are never labelled "Unknown City"
  const { lat, lng, city, country } = await resolveRequestGeo(
    request.headers, searchParams.get('lat'), searchParams.get('lng'), cityParam, countryParam
  );

  const quick = searchParams.get('quick') === '1' && !isInternal;

  const tmKey       = process.env.TICKETMASTER_API_KEY;
  const sgKey       = process.env.SEATGEEK_CLIENT_ID;

  // ── Pure place categories: OSM is the single source ───────────────────────
  // "Hotels" must mean hotels. These categories describe PLACES, and the only
  // source that knows a town's real places is OpenStreetMap. When Overpass is
  // slow or down we used to fall through to the generic event sources, so the
  // Hotels, Venues and Outdoors tabs all filled up with the same unrelated
  // parties — the app quietly lying about what it found. Now a place category
  // only ever returns places, and says so honestly when it has none.
  if (OSM_CATEGORIES.has(category)) {
    // Our own database first. Once a city has been fetched even once, this is
    // where its places come from — about a second instead of twenty, and it
    // keeps working when Overpass doesn't (which, measured, is often).
    const dbFirst = await placesFromDb(category, lat, lng, radius, count, page, visiting, quick ? 0 : photoBudgetMs, isInternal);
    if (dbFirst?.sufficient) {
      return NextResponse.json(
        { posts: dbFirst.posts, city, country, sources: ['db'], hasMore: dbFirst.hasMore },
        { headers: { 'Cache-Control': 'no-store', 'x-nova-cache': 'DB' } }
      );
    }
    // The DB knows a few places here but not a full page of them. Put those on
    // screen now rather than making the user watch a spinner for the whole
    // Overpass round-trip; the complete list replaces them when it lands.
    if (dbFirst && dbFirst.posts.length > 0) onPartial?.({ posts: dbFirst.posts, sources: ['db'] });

    try {
      const live = osmPosts(lat, lng, city, category, page, radius, count);
      if (quick) {
        const store = { city, country, lat, lng, isPlaceCategory: true };
        const ready = await Promise.race([live, new Promise<null>(r => setTimeout(() => r(null), QUICK_PLACES_MS))]);
        after(async () => {
          try {
            const found = withDistance((await live).posts, lat, lng);
            if (found.length > 0) await persistFeedResults(await finalizePhotos(found, photoBudgetMs), store);
          } catch { /* the waiting request reports an outage; a late one is retried next visit */ }
        });
        const now = ready?.posts.length ? withDistance(ready.posts, lat, lng) : dbFirst?.posts ?? [];
        return NextResponse.json(
          {
            posts: await finalizePhotos(visiting ? rankForVisitor(now) : now, 0), city, country,
            sources: ready?.posts.length ? ['osm'] : ['db'], hasMore: ready?.hasMore ?? false,
            ...(now.length === 0 ? { reason: ready ? 'no_places_nearby' : 'places_unavailable' } : {}),
          },
          { headers: { 'Cache-Control': 'no-store', 'x-nova-photos': 'pending' } }
        );
      }
      const { posts, hasMore } = await live;
      if (posts.length > 0) {
        let placed = withDistance(posts, lat, lng);
        // A visitor wants what's WORTH going to; a local wants what's CLOSE.
        // Nearest-first is why "where to eat in Barcelona" answered McDonald's.
        if (visiting) placed = rankForVisitor(placed);
        // The places are real and correctly ordered at this point; only their
        // photos are still being chased. On a cold city that ordering cost
        // Overpass ~20 seconds, and holding it back for another few seconds of
        // photo lookup meant the user saw nothing at all for the whole time.
        // Send the cards now — the photo pass below re-sends them filled in.
        onPartial?.({ posts: placed, sources: ['osm'] });
        const final = await finalizePhotos(placed, photoBudgetMs);
        // Write-through: the first visitor to a city pays Overpass's 20 seconds
        // once; everyone after is served from Postgres in about a second, and
        // the tab keeps working even when Overpass is down.
        //
        // NOT for the ingest cron. It fetches this route to do its work and then
        // upserts the results itself — with the country, the curation report and
        // geocoded venue coordinates that this path does not have. Persisting
        // here as well wrote every ingested row TWICE, and the two writes then
        // queued against each other for the same PostgREST connection pool.
        if (!isInternal) persistInBackground(final, { city, country, lat, lng, isPlaceCategory: true });
        return NextResponse.json(
          { posts: final, city, country, sources: ['osm'], hasMore },
          { headers: PLACE_CACHE }
        );
      }
      // Overpass answered, with nothing. Genuinely no places of this kind
      // nearby — an honest empty page, not a pile of unrelated events.
      return NextResponse.json(
        { posts: [], city, country, sources: ['osm'], hasMore: false, reason: 'no_places_nearby' },
        { headers: PLACE_CACHE }
      );
    } catch (err) {
      logSourceError('[feed/osm]', err);
      // Overpass unreachable and the DB had nothing for this area either, so we
      // report the outage rather than showing the wrong content. The client
      // offers a retry.
      return NextResponse.json(
        { posts: [], city, country, sources: [], hasMore: false, reason: 'places_unavailable' },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }
  }

  // ── Everything else: fan out to all relevant sources in parallel ──────────
  const tasks: Promise<{ source: string; posts: ApiPost[]; hasMore: boolean }>[] = [];

  if (tmKey && TM_CATEGORY_MAP[category]) {
    tasks.push(
      ticketmasterPosts(lat, lng, city, category, page, radius, count, days, tmKey)
        .then(r => ({ source: 'ticketmaster', ...r }))
        .catch(err => { logSourceError('[feed/tm]', err); return { source: 'ticketmaster', posts: [], hasMore: false }; })
    );
  }

  if (EB_CATEGORIES.has(category)) {
    tasks.push(
      fetchEventbriteEvents(city, country, lat, lng, count, category, page)
        .then(posts => ({ source: 'eventbrite', posts, hasMore: posts.length >= count }))
        .catch(err => { logSourceError('[feed/eb]', err); return { source: 'eventbrite', posts: [], hasMore: false }; })
    );
  }

  // Eventfrog: free, searched by COORDINATES, every event read from its own page
  // with the venue's exact pin. Covers AT/CH/DE/LI, including the small towns the
  // other sources skip (Baden had zero events before it). See sources/eventfrog.
  if (EF_CATEGORIES.has(category) && inEventfrogArea(lat, lng)) {
    tasks.push(
      fetchEventfrogEvents({ city, country, lat, lng, radiusKm: radius, category, count, page })
        .then(r => ({ source: 'eventfrog', ...r }))
        .catch(err => { logSourceError('[feed/eventfrog]', err); return { source: 'eventfrog', posts: [], hasMore: false }; })
    );
  }

  if (sgKey && SG_CATEGORIES.has(category)) {
    tasks.push(
      fetchSeatGeekEvents(lat, lng, category, page, radius, count, sgKey, city)
        .then(posts => ({ source: 'seatgeek', posts, hasMore: posts.length >= count }))
        .catch(err => { logSourceError('[feed/sg]', err); return { source: 'seatgeek', posts: [], hasMore: false }; })
    );
  }

  if (category === 'sightseeing') {
    tasks.push(
      wikipediaPosts(lat, lng, city, page, radius, count)
        .then(r => ({ source: 'wikipedia', ...r }))
        .catch(err => { logSourceError('[feed/wiki]', err); return { source: 'wikipedia', posts: [], hasMore: false }; })
    );
  }

  if (category === 'food') {
    tasks.push(
      osmPosts(lat, lng, city, 'food', page, radius, count)
        .then(r => ({ source: 'osm', ...r }))
        .catch(err => { logSourceError('[feed/food-osm]', err); return { source: 'osm', posts: [], hasMore: false }; })
    );
  }

  // Blend real OSM places into mixed categories + discover so every feed is rich
  // even for small towns with no ticketed events. Covers real museums, clubs,
  // cafés, gyms, parks, markets — all free, no API key, always local.
  if (OSM_BLEND_CATEGORIES.has(category) || category === 'discover') {
    // For discover, rotate through place types so each page feels different
    const osmCatForDiscover = category === 'discover'
      ? (['events', 'restaurants', 'art', 'fitness', 'music', 'community'] as const)[page % 6]
      : category as string;
    tasks.push(
      osmPosts(lat, lng, city, osmCatForDiscover, page, radius, count)
        .then(r => ({ source: 'osm', ...r }))
        .catch(err => { logSourceError('[feed/osm-blend]', err); return { source: 'osm', posts: [], hasMore: false }; })
    );
  }

  // Don't let the slowest source hold up the whole page. Overpass in particular
  // can take 25s on a cold area, and `Promise.all` made every user wait for it
  // even when Ticketmaster and Eventbrite had already answered in under a
  // second. We take whatever has resolved by the soft deadline and return that;
  // the stragglers still finish and land in the Redis/DB cache, so the next page
  // (and the next visitor) gets them. Nothing is lost — only the waiting.
  // `quick=1` (the endless Discover stream) takes what has answered by the
  // first deadline and skips the patience. That stream rotates through every
  // category and town ring, so one slow source must not hold the whole feed:
  // measured, Baden's own-town events took 26 s to come back empty, while its
  // restaurants and sights sat ready in the database behind them.
  const results = await settleWithDeadline(tasks, SOURCE_DEADLINE_MS, count, quick ? SOURCE_DEADLINE_MS : SOURCE_PATIENT_MS);
  let pool = dropExpired(dedupePosts(results.flatMap(r => r.posts)));
  const sources = results.filter(r => r.posts.length > 0).map(r => r.source);
  let anyMore = results.some(r => r.hasMore);

  // ── Nova AI crawler (FREE) — read real events off the web ourselves ───────
  // Our OWN web-reading engine: it fetches public event pages and extracts real
  // events from their schema.org JSON-LD. No key, no per-call credits. The town
  // and village sites are read around the clock by the scout (lib/scout), whose
  // finds are already in the database by the time anybody asks.
  // Always crawl web sources to maximise local content density; merge with
  // whatever the keyed APIs already returned so the feed is as full as possible.
  if (category !== 'sightseeing') {
    try {
      const crawled = await crawlCityEvents({ city, country, lat, lng, category, count, page });
      if (crawled.length > 0) {
        pool = dropExpired(dedupePosts([...pool, ...crawled]));
        sources.push('nova_ai');
        anyMore = anyMore || page < 6;
      }
    } catch (err) {
      console.error('[feed/novaAI]', err);
    }
  }

  // ── Strict locality ───────────────────────────────────────────────────────
  // Never show content from outside the radius the client asked for. The client
  // widens the radius in tiers (15→45→100→200 km) and labels anything beyond the
  // home city under a "nearby towns" divider — so a Baden user only sees Vienna
  // once they explicitly scroll into the wider tier, never on the local view.
  // Some upstream sources (e.g. Ticketmaster's sparse-area auto-expansion) reach
  // farther than asked; we drop those here. Posts without coordinates are kept
  // (they were generated for the requested city and can't be range-checked).
  const located = withDistance(pool, lat, lng);
  let local = located.filter(p => p.distanceKm == null || p.distanceKm <= radius);

  // Nova Brain's quality gate, applied live as well as at ingest — otherwise a
  // city we haven't ingested yet still shows the filler (empty captions, stock
  // photos, no venue) that the curator would have dropped.
  //
  // The guard matters more than the gate: we only drop filler when doing so
  // still leaves a full page. A quiet town keeps everything it has, because a
  // thin real listing beats an empty feed and this app's promise is coverage.
  if (local.length > count) {
    const floor = qualityFloorFor(local.length);
    const good = local.filter(p => assessQuality(p).score >= floor);
    if (good.length >= count) local = good;
  }

  // No invented events: if every real source is empty, return an honest empty
  // page — the client shows a clear "no events found" state instead
  let final = rankAndMix(local, count * 2, category);
  // Same rule for the blended categories: someone planning a trip to Rome wants
  // the Pantheon before the nearest sandwich bar.
  if (visiting) final = rankForVisitor(final);

  // Cold-start cushion: tiny towns can have nothing within radius even after
  // expansion. Rather than a dead feed, fall back to upcoming events anywhere in
  // the same country (from our DB). Honest — still real events, just farther out.
  // Only at the WIDER tiers (radius ≥ 100 km): on the tight local view we keep
  // the promise that nothing far away leaks in, and let the client expand first.
  if (final.length === 0 && radius >= 100 && dbReadEnabled && country) {
    try {
      const countryPosts = await queryEventsByCountry({ country, category, limit: count, offset: page * count });
      if (countryPosts.length > 0) {
        final = withDistance(countryPosts, lat, lng);
        sources.push('db_country');
        anyMore = anyMore || countryPosts.length >= count;
      }
    } catch { /* fall back to empty */ }
  }

  // Same idea as the place path: the feed is ranked and final in everything but
  // its pictures, so it goes out before the photo backfill rather than after.
  if (final.length > 0) onPartial?.({ posts: final, sources });

  // Same rule as the database path: the Discover stream never waits for photos.
  const finalPosts = await finalizePhotos(final, quick ? 0 : photoBudgetMs);

  // Everything we just computed live goes into our own database, so the next
  // person asking about this city — through the feed, the chatbot or the trip
  // planner — is answered from Postgres instead of re-hitting every upstream.
  // This is how coverage grows: every visit to a new city seeds it.
  // Skipped for the ingest cron, which does its own, better-informed write —
  // see the note on the other persist call above.
  const store = { city, country, lat, lng, isPlaceCategory: category === 'food' || category === 'sightseeing' };
  if (quick) after(async () => { await persistFeedResults(await finalizePhotos(final, photoBudgetMs), store); });
  else if (!isInternal) persistInBackground(finalPosts, store);

  return NextResponse.json(
    {
      posts: finalPosts,
      city, country, sources,
      hasMore: anyMore || final.length >= count,
      page,
    },
    { headers: quick ? { 'Cache-Control': 'no-store', 'x-nova-photos': 'pending' } : final.length > 0 ? EVENT_CACHE : { 'Cache-Control': 'no-store' } }
  );
}
