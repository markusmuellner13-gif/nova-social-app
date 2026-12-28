// Winter sports from OpenStreetMap: ski areas, lifts, slopes, sledging runs,
// cross-country trails, ice rinks, ski schools and rental — worldwide and free.
//
// The raw data is wildly uneven: around Ischgl it is 396 objects, 272 of them
// single pistes named "16" or "42". Shown as is, the ski area itself would be
// lost in its own slopes. So everything is put into tiers, and each tier only
// gets as much room as a visitor would want from it. Pure except the query text.

import type { OverpassElement } from './osm';

const AREA = '(around:RADIUS,LAT,LNG)';
export const SNOW_QUERY = `[out:json][timeout:12];(
    nwr["landuse"="winter_sports"]["name"]${AREA};
    relation["site"="piste"]["name"]${AREA};
    nwr["piste:type"~"^(downhill|nordic|sled|snow_park|ice_skate)$"]["name"]${AREA};
    way["aerialway"~"^(cable_car|gondola|chair_lift|mixed_lift)$"]["name"]${AREA};
    nwr["leisure"="ice_rink"]["name"]${AREA};
    nwr["sport"~"skiing|ice_skating|toboggan|snowboard|ski_jumping|biathlon"]["name"]${AREA};
    nwr["amenity"~"^(ski_rental|ski_school)$"]["name"]${AREA};
    nwr["shop"="ski"]["name"]${AREA};
  );out tags center 600;`;

export type SnowTier = 'area' | 'ice' | 'sled' | 'nordic' | 'park' | 'lift' | 'piste' | 'school' | 'shop' | 'other';

export function snowTier(t: Record<string, string>): SnowTier | null {
  const p = t['piste:type'] ?? '', sport = t.sport ?? '';
  if (t.landuse === 'winter_sports' || t.site === 'piste') return 'area';
  if (t.leisure === 'ice_rink' || p === 'ice_skate') return 'ice';
  if (p === 'sled') return 'sled';
  if (p === 'nordic') return 'nordic';
  if (p === 'snow_park') return 'park';
  if (p === 'downhill') return 'piste';
  if (t.aerialway) return 'lift';
  if (t.amenity === 'ski_school') return 'school';
  if (t.amenity === 'ski_rental' || t.shop === 'ski') return 'shop';
  if (t.shop) return t.shop === 'sports' && /ski/.test(sport) ? 'shop' : null;
  if (/ice_skating/.test(sport)) return 'ice';
  if (/toboggan/.test(sport)) return 'sled';
  return sport ? 'other' : null;
}

// How many of each tier one place may show, in the order they lead.
const ROOM: [SnowTier, number][] = [
  ['area', 12], ['sled', 6], ['ice', 8], ['nordic', 8], ['park', 4],
  ['lift', 8], ['school', 6], ['shop', 8], ['piste', 10], ['other', 6],
];

/** "16", "4a", "Piste 12" — a slope number means nothing outside its ski area. */
const JUST_A_NUMBER = /^(piste|abfahrt|run|trail|loipe|nr\.?|no\.?)?\s*[\d.\-/]+\s*[a-z]?$/i;
const NOT_RUNNING = /^(yes|true)$/;

function tidyName(name: string): string {
  // Slope maps append the run number: "Panorama Piste (3)", "Zau[:ber:]g".
  return name.replace(/\s*\(\d+[a-z]?\)\s*$/i, '').replace(/\[:(\w+):\]/g, '$1').trim();
}

export function pickSnowPlaces(els: OverpassElement[]): OverpassElement[] {
  const tiers = new Map<SnowTier, OverpassElement[]>();
  const seen = new Set<string>();
  for (const el of els) {
    const t = el.tags ?? {};
    const name = tidyName(t.name ?? '');
    if (name.length < 3 || JUST_A_NUMBER.test(name)) continue;
    if (NOT_RUNNING.test(t.disused ?? '') || NOT_RUNNING.test(t.abandoned ?? '')) continue;
    const tier = snowTier(t);
    if (!tier) continue;
    // A slope or trail is mapped as many short segments of the same name.
    const key = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    if (seen.has(key)) continue;
    seen.add(key);
    const list = tiers.get(tier) ?? [];
    list.push({ ...el, tags: { ...t, name } });
    tiers.set(tier, list);
  }
  // Within a tier, the ones people know: an article, a website, more detail.
  const weight = (e: OverpassElement) =>
    (e.tags?.wikidata || e.tags?.wikipedia ? 4 : 0) + (e.tags?.website || e.tags?.['contact:website'] ? 2 : 0)
    + Math.min(Object.keys(e.tags ?? {}).length, 20) / 20;
  const queues = ROOM.map(([tier, room]) =>
    (tiers.get(tier) ?? []).sort((a, b) => weight(b) - weight(a)).slice(0, room));

  // The ski areas lead; everything after them alternates, so page one shows a
  // sledging run and an ice rink rather than ten lifts.
  const [areas, ...rest] = queues;
  const out = [...areas];
  for (let i = 0; rest.some(q => i < q.length); i++) for (const q of rest) if (q[i]) out.push(q[i]);
  return out;
}

const LABELS: Record<SnowTier, { label: string; emoji: string }> = {
  area:   { label: 'ski area', emoji: '⛷️' },
  ice:    { label: 'ice rink', emoji: '⛸️' },
  sled:   { label: 'sledging run', emoji: '🛷' },
  nordic: { label: 'cross-country trail', emoji: '🎿' },
  park:   { label: 'snow park', emoji: '🏂' },
  lift:   { label: 'mountain lift', emoji: '🚠' },
  piste:  { label: 'ski run', emoji: '⛷️' },
  school: { label: 'ski school', emoji: '🎿' },
  shop:   { label: 'ski rental & shop', emoji: '🎿' },
  other:  { label: 'winter sports spot', emoji: '❄️' },
};

export function snowKind(tags: Record<string, string>): { label: string; emoji: string } {
  return LABELS[snowTier(tags) ?? 'other'];
}

const LEVEL: Record<string, string> = {
  novice: 'Beginners', easy: 'Easy', intermediate: 'Intermediate',
  advanced: 'Advanced', expert: 'Experts only', freeride: 'Freeride',
};

export function describeSnow(tags: Record<string, string>, city: string): string {
  const name = tags.name ?? 'This spot';
  switch (snowTier(tags)) {
    case 'area':   return `${name} is a ski area near ${city} — slopes, lifts and mountain air. Check the operator's page for today's open lifts and snow before you set off.`;
    case 'ice':    return `Lace up your skates at ${name}, an ice rink near ${city}. Opening times change with the season, so have a look before you go.`;
    case 'sled':   return `${name} is a sledging run near ${city} — bring a sledge or rent one nearby, and make an afternoon of it.`;
    case 'nordic': return `${name} is a cross-country skiing trail near ${city} — quiet, scenic, and easy to fit around the rest of your day.`;
    case 'park':   return `${name} is the snow park near ${city} — jumps, rails and boxes for skiers and boarders.`;
    case 'lift':   return `${name} takes you up the mountain near ${city} — for the slopes in winter, and often for the view all year round.`;
    case 'piste':  return `${name} is one of the ski runs near ${city}.${LEVEL[tags['piste:difficulty'] ?? ''] ? ` Level: ${LEVEL[tags['piste:difficulty']].toLowerCase()}.` : ''} Part of the local ski area — check that it is open before you go.`;
    case 'school': return `${name} teaches skiing and snowboarding near ${city} — first turns or better technique, for kids and adults.`;
    case 'shop':   return `${name} has you covered for skis, boards and boots in the ${city} area — rent or buy before you hit the slopes.`;
    default:       return `${name} is a winter sports spot near ${city}.`;
  }
}

/** Only what OpenStreetMap actually records — nothing about today's snow. */
export function snowExtras(tags: Record<string, string>): string[] {
  const out: string[] = [];
  const level = LEVEL[tags['piste:difficulty'] ?? ''];
  if (level) out.push(`🎯 ${level}`);
  const minutes = parseFloat(tags['aerialway:duration'] ?? '');
  if (Number.isFinite(minutes) && minutes > 0) out.push(`⏱️ ${Math.round(minutes)} min ride`);
  if (/yes/.test(tags['piste:lit'] ?? tags.lit ?? '')) out.push('🌙 Floodlit');
  if (tags.winter_season || tags.seasonal === 'winter') out.push('❄️ Winter season');
  return out;
}
