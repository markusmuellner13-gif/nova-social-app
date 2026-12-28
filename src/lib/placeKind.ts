// What kind of place is this — a metropolis, a town, or a village?
//
// Everything local in the app hangs off the answer: how wide "here" is, whether
// neighbouring villages are bundled in, which copy the feed shows. It used to be
// guessed from whether the geocoder filled in `address.city`, which Nominatim
// also does for tiny municipalities: Semmering (~600 people) and Hallstatt came
// back as cities and were given Vienna's 22 km ring.
//
// Population decides when OpenStreetMap has it; the place tag decides otherwise.
// Pure and shared by the server geocoder and the browser fallback.

export type PlaceKind = 'metro' | 'town' | 'village';

export const METRO_LOCAL_KM = 22;
export const TOWN_LOCAL_KM = 16;

const METRO_POP = 100_000;
const TOWN_POP = 10_000;

export function localKmFor(kind: PlaceKind): number {
  return kind === 'metro' ? METRO_LOCAL_KM : TOWN_LOCAL_KM;
}

export interface NominatimPlace {
  name?: string;
  addresstype?: string;
  address?: Record<string, string>;
  extratags?: Record<string, string> | null;
}

export interface ResolvedPlace {
  city: string;
  country: string;
  countryCode: string;
  kind: PlaceKind;
  localKm: number;
  district?: string;
  area?: string;
}

/** "25 000", "25,000" and "25000" all appear in OSM. */
export function parsePopulation(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = parseInt(raw.replace(/[\s,.'’]/g, ''), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const PART_OF_CITY = new Set(['suburb', 'borough', 'city_district', 'quarter', 'neighbourhood']);

export function kindOf(p: NominatimPlace): PlaceKind {
  const a = p.address ?? {};
  const tags = p.extratags ?? {};
  // A borough of a named city is that city, whatever the borough's own size.
  if (a.city && PART_OF_CITY.has(p.addresstype ?? '')) return 'metro';
  const pop = parsePopulation(tags.population);
  if (pop !== null) return pop >= METRO_POP ? 'metro' : pop >= TOWN_POP ? 'town' : 'village';
  const tag = tags.linked_place ?? tags.place;
  if (tag === 'city') return 'metro';
  if (tag === 'town') return 'town';
  if (tag === 'village' || tag === 'hamlet') return 'village';
  if (a.village || a.hamlet) return 'village';
  if (a.town) return 'town';
  // Only `city` is filled in. A real city either has urban districts or is its
  // own county; a small municipality sits inside one.
  if (a.city) return a.suburb || a.borough || a.city_district || !a.county ? 'metro' : 'village';
  return 'town';
}

export function cityName(a: Record<string, string>): string {
  return a.city || a.town || a.village || a.municipality || a.county || a.state || '';
}

/** Land-registry wording OpenStreetMap carries in front of some names in Austria. */
const CADASTRAL = /^(Katastralgemeinde|KG)\s+/i;

/**
 * One resolved place from a street-level lookup, plus (when available) the
 * municipality-level record that carries the population and the official name.
 */
export function resolvePlace(detail: NominatimPlace, municipality?: NominatimPlace | null): ResolvedPlace | null {
  const a = detail.address ?? {};
  const m = municipality?.address ?? {};
  const city = m.city || m.town || m.village || m.municipality || cityName(a);
  if (!city) return null;
  const kind = kindOf(municipality?.address ? municipality : detail);
  const pick = (...xs: (string | undefined)[]) => xs.find(x => x && x !== city);
  return {
    city,
    country: a.country || m.country || '',
    countryCode: (a.country_code || m.country_code || '').toUpperCase(),
    kind,
    localKm: localKmFor(kind),
    // The admin district the place sits in — county (UK/US/IE), Landkreis/Bezirk
    // (DE/AT), arrondissement/département (FR), provincia (IT/ES).
    district: pick(a.county, a.state_district, a.city_district, a.district, a.region),
    // The neighbourhood — or, in the mountains, the hamlet — the fix is in.
    area: [a.suburb, a.neighbourhood, a.quarter, a.city_district, a.borough, a.village, a.hamlet, a.isolated_dwelling]
      .map(x => x?.replace(CADASTRAL, '').trim())
      // "Kurort Semmering, Semmering" says nothing the town's name doesn't.
      .find(x => x && !x.toLowerCase().includes(city.toLowerCase())),
  };
}
