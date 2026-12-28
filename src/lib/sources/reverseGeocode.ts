// Coordinates → "where is the user?", server-side.
//
// Why not from the browser, as before: every phone called Nominatim itself, its
// usage policy forbids that at scale, and the fallback (BigDataCloud) was not in
// the CSP — so one throttled lookup left the user in their previous town. Here
// each ~100 m square is looked up once for everybody and remembered.

import { cacheGet, cacheSet, cacheIncr } from '@/lib/serverCache';
import { cityName, localKmFor, resolvePlace, type NominatimPlace, type ResolvedPlace } from '@/lib/placeKind';

const HEADERS = {
  'User-Agent': 'Nova-App/2.0 (+https://nova-phi-liart.vercel.app; contact@nova-app.com)',
  'Accept-Language': 'en',
};
const DAY = 86_400;

// Just under Nominatim's "max 1 request/second" policy, app-wide — shared with
// the city search, because it is one egress and one policy.
const NOMINATIM_PER_MINUTE = 50;

export async function nominatimAllowed(): Promise<boolean> {
  const n = await cacheIncr(`nova:geocode:upstream:${Math.floor(Date.now() / 60_000)}`, 120);
  return n === null || n <= NOMINATIM_PER_MINUTE;
}

async function nominatim(lat: string, lng: string, zoom: number): Promise<NominatimPlace | null> {
  if (!(await nominatimAllowed())) return null;
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=jsonv2&extratags=1&zoom=${zoom}`,
      { headers: HEADERS, signal: AbortSignal.timeout(4000) },
    );
    if (!res.ok) return null;
    const d = await res.json() as NominatimPlace;
    return d.address ? d : null;
  } catch { return null; }
}

async function bigDataCloud(lat: string, lng: string): Promise<ResolvedPlace | null> {
  try {
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=en`,
      { signal: AbortSignal.timeout(4000) },
    );
    if (!res.ok) return null;
    const d = await res.json() as { city?: string; locality?: string; principalSubdivision?: string; countryName?: string; countryCode?: string };
    const city = d.city || d.locality || d.principalSubdivision || '';
    if (!city) return null;
    // It carries no size. A city with a separately named locality inside it has
    // districts, so it is big; anything else is safest treated as a town.
    const kind = d.city && d.locality && d.locality !== d.city ? 'metro' : 'town';
    return {
      city, country: d.countryName ?? '', countryCode: (d.countryCode ?? '').toUpperCase(),
      kind, localKm: localKmFor(kind),
      district: d.principalSubdivision && d.principalSubdivision !== city ? d.principalSubdivision : undefined,
      area: d.locality && d.locality !== city ? d.locality : undefined,
    };
  } catch { return null; }
}

export async function reverseGeocode(latIn: number, lngIn: number): Promise<ResolvedPlace | null> {
  const lat = latIn.toFixed(3), lng = lngIn.toFixed(3);
  const key = `nova:rgeo:v1:${lat}:${lng}`;
  const cached = await cacheGet<ResolvedPlace>(key);
  if (cached?.city) return cached;

  const detail = await nominatim(lat, lng, 16);
  const a = detail?.address;
  if (detail && a && cityName(a)) {
    // The municipality record (population, official name) is the same for every
    // street in it, so it is fetched once per municipality.
    const muniKey = `nova:muni:v1:${[a.country_code, a.state, a.county, a.municipality, a.city, a.town, a.village]
      .map(x => (x ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')).join('|')}`;
    let muni = await cacheGet<NominatimPlace>(muniKey);
    if (!muni) {
      const full = await nominatim(lat, lng, 10);
      if (full) {
        const t = full.extratags ?? {};
        muni = {
          addresstype: full.addresstype, address: full.address,
          extratags: Object.fromEntries(['population', 'place', 'linked_place'].filter(k => t[k]).map(k => [k, t[k]])),
        };
        await cacheSet(muniKey, muni, 90 * DAY);
      }
    }
    const place = resolvePlace(detail, muni);
    if (place) {
      // Without the municipality record the size is a guess — remember it briefly.
      await cacheSet(key, place, muni ? 30 * DAY : 600);
      return place;
    }
  }

  const fallback = await bigDataCloud(lat, lng);
  if (fallback) await cacheSet(key, fallback, 3600);
  return fallback;
}
