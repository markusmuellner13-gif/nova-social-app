import { NextRequest, NextResponse } from 'next/server';
import { finalizePhotos } from '@/lib/sources/venuePhoto';
import { resolveRequestGeo } from '@/lib/sources/geocode';
import { fetchTicketmaster, tmEventToPost, TM_CATEGORY_MAP } from '@/lib/sources/ticketmaster';
import { fetchEventbriteEvents } from '@/lib/sources/eventbrite';
import { fetchOverpassPlaces, overpassToPost } from '@/lib/sources/osm';
import { fetchWikipediaNearby, fetchWikipediaSummary, wikiToPost } from '@/lib/sources/wikipedia';
import { logSourceError } from '@/lib/sourceBreaker';

export const maxDuration = 60;

// Cache headers — events/community: short edge cache; places: 1h client / 24h CDN
const NO_CACHE    = { 'Cache-Control': 'no-store, max-age=0' };
const EVENT_CACHE = { 'Cache-Control': 'public, s-maxage=240, stale-while-revalidate=900' };
const PLACE_CACHE = { 'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600' };
const WIKI_CACHE  = { 'Cache-Control': 'public, max-age=3600, s-maxage=3600' };

// Valid categories — prevents injection via query params
const VALID_CATEGORIES = new Set([
  'events','music','sports','art','fitness','food',
  'sightseeing','lifestyle','discover','shops','venues','community',
  'restaurants','hotels','rentals','travel','tech','pets','fashion','outdoors','snow',
]);

// Categories served by OpenStreetMap Overpass (real local places)
const OSM_CATEGORIES = new Set(['shops','venues','restaurants','hotels','rentals','outdoors','snow']);

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);

  // Sanitize all inputs — prevents injection via URL params
  const cityParam    = (searchParams.get('city')    ?? '').slice(0, 100).replace(/[<>'"\\]/g, '');
  const countryParam = (searchParams.get('country') ?? '').slice(0, 100).replace(/[<>'"\\]/g, '');
  const page    = Math.max(0, Math.min(20, parseInt(searchParams.get('page')   || '0',  10)));
  const radius  = Math.max(1, Math.min(200, parseInt(searchParams.get('radius') || '25', 10)));
  const count   = Math.max(1, Math.min(20, parseInt(searchParams.get('count')  || '8',  10)));
  const rawCat  = searchParams.get('category') ?? 'events';
  const category = VALID_CATEGORIES.has(rawCat) ? rawCat : 'events';
  const source  = searchParams.get('source') ?? '';

  // Explicit coords → IP geolocation → Vienna default; city guard ensures no
  // post is ever labelled "Unknown City"
  const { lat, lng, city, country } = await resolveRequestGeo(
    request.headers, searchParams.get('lat'), searchParams.get('lng'), cityParam, countryParam
  );

  const tmKey       = process.env.TICKETMASTER_API_KEY;

  // ── TOURISM: events promoted on the city's official tourism websites ──────
  // (festivals, markets, seasonal celebrations missing from ticket platforms)
  if (source === 'tourism') {
    // Structured event data scraped from Eventbrite city pages
    try {
      const posts = await fetchEventbriteEvents(city, country, lat, lng, count, 'events', page);
      if (posts.length > 0) {
        return NextResponse.json({ posts: await finalizePhotos(posts), city, country, source: 'eventbrite', hasMore: false }, { headers: PLACE_CACHE });
      }
    } catch (err) {
      logSourceError('[events/tourism/eventbrite]', err);
    }
    return NextResponse.json({ posts: [], city, country, source: 'tourism', hasMore: false }, { headers: NO_CACHE });
  }

  // ── OSM PLACES: shops / venues / restaurants / hotels / rentals ───────────
  if (OSM_CATEGORIES.has(category)) {
    try {
      const radiusM = Math.min(radius * 1000, 10000);
      const elements = await fetchOverpassPlaces(lat, lng, category, radiusM);

      if (elements.length === 0) throw new Error('No OSM places found nearby');

      const pageEls = elements.slice(page * count, page * count + count);
      if (pageEls.length === 0) {
        return NextResponse.json({ posts: [], city, country, source: 'osm', hasMore: false }, { headers: PLACE_CACHE });
      }

      const placeData = pageEls.map(el => ({
        name: el.tags?.name ?? 'Unknown',
        type: el.tags?.shop ?? el.tags?.amenity ?? el.tags?.leisure ?? category,
        address: [el.tags?.['addr:street'], el.tags?.['addr:housenumber']].filter(Boolean).join(' '),
      }));

      const descriptions = placeData.map(p => `${p.name} is a popular ${p.type} in ${city}.`);

      const posts = await Promise.all(
        pageEls.map((el, i) => overpassToPost(el, city, category, descriptions[i] ?? '', /* tryRealPhoto */ true))
      );

      const hasMore = (page + 1) * count < elements.length;
      return NextResponse.json({ posts: await finalizePhotos(posts), city, country, source: 'osm', hasMore }, { headers: PLACE_CACHE });
    } catch (err) {
      logSourceError('[events/overpass]', err);
      // Fall through to the event sources below
    }
  }

  // ── COMMUNITY: real local gatherings and meetups ─────────────────
  if (category === 'community') {
    try {
      const ebPosts = await fetchEventbriteEvents(city, country, lat, lng, count, 'community', page);
      if (ebPosts.length > 0) {
        return NextResponse.json({ posts: await finalizePhotos(ebPosts), city, country, source: 'eventbrite', hasMore: ebPosts.length >= count }, { headers: PLACE_CACHE });
      }
    } catch (err) {
      logSourceError('[events/community/eventbrite]', err);
    }
    return NextResponse.json({ posts: [], city, country, source: 'none', hasMore: false }, { headers: NO_CACHE });
  }

  // ── SIGHTSEEING: Wikipedia GeoSearch + Summary API (free, real photos) ────
  if (category === 'sightseeing') {
    try {
      const radiusM = Math.min(radius * 1000, 10000);
      const nearby = await fetchWikipediaNearby(lat, lng, radiusM);

      if (nearby.length === 0) throw new Error('No Wikipedia articles nearby');

      const pagePOIs = nearby.slice(page * count, page * count + count);
      if (pagePOIs.length === 0) {
        return NextResponse.json({ posts: [], city, country, source: 'wikipedia', hasMore: false }, { headers: WIKI_CACHE });
      }

      const summaries = await Promise.all(pagePOIs.map(p => fetchWikipediaSummary(p.title)));

      const poiData = pagePOIs.map((p, i) => ({
        name: p.title,
        extract: summaries[i]?.extract ?? `${p.title} is a landmark near ${city}.`,
      }));

      const descriptions = poiData.map(p => p.extract.slice(0, 300));

      const posts = await Promise.all(pagePOIs.map((poi, i) =>
        wikiToPost(poi, summaries[i], descriptions[i] ?? poiData[i].extract.slice(0, 300), city)
      ));

      const hasMore = (page + 1) * count < nearby.length;
      return NextResponse.json({ posts: await finalizePhotos(posts), city, country, source: 'wikipedia', hasMore }, { headers: WIKI_CACHE });
    } catch (err) {
      logSourceError('[events/sightseeing/wikipedia]', err);
      // Fall through to Eventbrite below
    }
  }

  // ── EVENTS / SPORTS / MUSIC: Ticketmaster ───────────────────────────
  if (category !== 'sightseeing') {
    if (tmKey && TM_CATEGORY_MAP[category]) {
      try {
        // Smart radius: expand server-side when the local area is sparse
        let { events: tmEvents, totalPages } = await fetchTicketmaster(lat, lng, category, page, radius, tmKey);
        if (tmEvents.length < 4 && radius <= 25) {
          const expanded = await fetchTicketmaster(lat, lng, category, page, 75, tmKey).catch(() => ({ events: [], totalPages: 0 }));
          if (expanded.events.length > tmEvents.length) { tmEvents = expanded.events; totalPages = expanded.totalPages; }
        }
        if (tmEvents.length < 4 && radius <= 75) {
          const expanded = await fetchTicketmaster(lat, lng, category, page, 150, tmKey).catch(() => ({ events: [], totalPages: 0 }));
          if (expanded.events.length > tmEvents.length) { tmEvents = expanded.events; totalPages = expanded.totalPages; }
        }

        if (tmEvents.length > 0) {
          const descriptions = tmEvents.map(ev => `${ev.name} at ${ev._embedded?.venues?.[0]?.name ?? city}.`);

          const posts = tmEvents.map((ev, i) => tmEventToPost(ev, descriptions[i] ?? '', city));
          return NextResponse.json({ posts: await finalizePhotos(posts), city, country, source: 'ticketmaster', hasMore: page < totalPages - 1, totalPages }, { headers: EVENT_CACHE });
        }
      } catch (err) {
        logSourceError('[events/ticketmaster]', err);
      }
    }


    // FOOD free fallback — real local restaurants/cafés/bars from OpenStreetMap
    // (no API key, no AI credits) instead of generic event filler
    if (category === 'food') {
      try {
        const radiusM = Math.min(radius * 1000, 10000);
        const elements = await fetchOverpassPlaces(lat, lng, 'restaurants', radiusM);
        const pageEls = elements.slice(page * count, page * count + count);
        if (pageEls.length > 0) {
          const placeData = pageEls.map(el => ({
            name: el.tags?.name ?? 'Unknown',
            type: el.tags?.amenity ?? 'restaurant',
            address: [el.tags?.['addr:street'], el.tags?.['addr:housenumber']].filter(Boolean).join(' '),
          }));
          const descriptions = placeData.map(p => `${p.name} is a popular ${p.type} in ${city}.`);

          const posts = await Promise.all(
            pageEls.map((el, i) => overpassToPost(el, city, 'food', descriptions[i] ?? '', /* tryRealPhoto */ true))
          );

          const hasMore = (page + 1) * count < elements.length;
          return NextResponse.json({ posts: await finalizePhotos(posts), city, country, source: 'osm', hasMore }, { headers: PLACE_CACHE });
        }
      } catch (err) {
        logSourceError('[events/food/osm]', err);
      }
    }
  }

  // ── FREE FALLBACK: real events from Eventbrite city pages (no keys/credits)
  try {
    const ebPosts = await fetchEventbriteEvents(city, country, lat, lng, count, category, page);
    if (ebPosts.length > 0) {
      return NextResponse.json({ posts: await finalizePhotos(ebPosts), city, country, source: 'eventbrite', hasMore: ebPosts.length >= count }, { headers: PLACE_CACHE });
    }
  } catch (err) {
    logSourceError('[events/eventbrite]', err);
  }

  // No invented events: when every real source is empty, say so honestly
  return NextResponse.json({
    posts: [],
    city, country, source: 'none', hasMore: false,
  }, { headers: NO_CACHE });
}
