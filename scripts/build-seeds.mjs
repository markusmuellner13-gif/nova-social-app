// Builds the two seed files the background jobs work through:
//
//   data/atlas.json.gz  places worth visiting that have their own photo
//   data/towns.json.gz  towns and villages with a website, for Nova Scout
//
//   node scripts/build-seeds.mjs <folder with the Wikidata lists>
//
// The lists are plain Wikidata query results (see docs/NOVA_SCOUT.md for the
// queries). Only ids and an order are kept for places: their names, facts and
// photos are fetched fresh by /api/cron/atlas, so nothing here goes stale.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dir = process.argv[2];
const TARGET = 170_000;

// List → [app category, bonus]. The bonus is in "Wikipedia languages": a ski
// area known in 3 languages is worth more to a visitor than a church in 6.
const KINDS = {
  ski_resort: ['snow', 14], skijump: ['snow', 5],
  waterfall: ['outdoors', 8], cave: ['outdoors', 6], viewpoint: ['outdoors', 9], natpark: ['outdoors', 10], botanical: ['outdoors', 7],
  garden: ['outdoors', 3], beach: ['outdoors', 8], trail: ['outdoors', 8], hut: ['outdoors', 5], cablecar: ['outdoors', 7], waterpark: ['outdoors', 7],
  natreserve: ['outdoors', 1], park: ['outdoors', 1], lake: ['outdoors', 0], mountain: ['outdoors', 0], island: ['outdoors', 0],
  zoo: ['sightseeing', 9], aquarium: ['sightseeing', 9], amusement: ['sightseeing', 10], planetarium: ['sightseeing', 7], openairmuseum: ['sightseeing', 7],
  museum: ['sightseeing', 5], obstower: ['sightseeing', 7], lighthouse: ['sightseeing', 4], castle: ['sightseeing', 5], palace: ['sightseeing', 3],
  fort: ['sightseeing', 3], ruins: ['sightseeing', 2], windmill: ['sightseeing', 1], cathedral: ['sightseeing', 4], monastery: ['sightseeing', 1],
  mosque: ['sightseeing', 0], temple: ['sightseeing', 2], church: ['sightseeing', -2], archsite: ['sightseeing', 0], monument: ['sightseeing', -1],
  square: ['sightseeing', 0], tower: ['sightseeing', 0], bridge: ['sightseeing', -1], library: ['sightseeing', -1],
  artgallery: ['art', 5], theatre: ['venues', 2], opera: ['venues', 5], concert: ['venues', 5], spa: ['lifestyle', 6],
  stadium: ['sports', 0], racetrack: ['sports', 2], golf: ['sports', 3], icerink: ['sports', 3],
  market: ['food', 5], brewery: ['food', 4], winery: ['food', 6],
};
export const CATEGORIES = [...new Set(Object.values(KINDS).map(k => k[0]))];

const PHOTO = /\.jpe?g$/i;
const NOT_PHOTO = /\b(?:map|karte|locator|logo|wappen|coat[ _]of[ _]arms|flag|plan|drawing|diagram|scan|stamp|engraving|painting|postcard)\b/i;

const best = new Map();
for (const [kind, [category, bonus]] of Object.entries(KINDS)) {
  const file = path.join(dir, `L_${kind}.json`);
  if (!fs.existsSync(file)) { console.warn('missing', kind); continue; }
  for (const [qid, links, lat, lng, image] of JSON.parse(fs.readFileSync(file, 'utf8'))) {
    if (!PHOTO.test(image) || NOT_PHOTO.test(image.replace(/_/g, ' '))) continue;
    if (!Number.isFinite(lat) || Math.abs(lat) > 80 || (!lat && !lng)) continue;
    const score = Math.min(60, links) + bonus;
    const have = best.get(qid);
    if (!have || score > have.score) best.set(qid, { qid, category, score, lat, lng });
  }
}

// Take turns between areas (~25 km), best place first in each. Taking the
// overall best instead would hand half the list to Paris, London and Rome and
// leave a village in Styria with nothing.
const cells = new Map();
for (const p of best.values()) {
  const key = `${Math.floor(p.lat / 0.22)}:${Math.floor(p.lng / 0.3)}`;
  (cells.get(key) ?? cells.set(key, []).get(key)).push(p);
}
const ranked = [];
for (const list of cells.values()) {
  list.sort((a, b) => b.score - a.score);
  // How much a place is worth falls with how many its area already has.
  list.forEach((p, i) => ranked.push({ ...p, rank: p.score * 1.2 - i * 0.55 }));
}
ranked.sort((a, b) => b.rank - a.rank);
const chosen = ranked.slice(0, TARGET);

const atlas = { categories: CATEGORIES, places: chosen.map(p => [Number(p.qid.slice(1)), CATEGORIES.indexOf(p.category)]) };
fs.mkdirSync('data', { recursive: true });
fs.writeFileSync('data/atlas.json.gz', zlib.gzipSync(JSON.stringify(atlas), { level: 9 }));
const per = {};
for (const p of chosen.slice(0, 110_000)) per[p.category] = (per[p.category] ?? 0) + 1;
console.log(`atlas: ${best.size} candidates, ${cells.size} areas, ${chosen.length} kept,`, fs.statSync('data/atlas.json.gz').size, 'bytes; first 110k:', per);

// ── Towns ────────────────────────────────────────────────────────────────────
const NAMES = { Q40: 'Austria', Q230: 'Georgia', Q232: 'Kazakhstan', Q399: 'Armenia', Q736: 'Ecuador', Q39: 'Switzerland', Q183: 'Germany', Q38: 'Italy', Q142: 'France', Q29: 'Spain', Q145: 'United Kingdom', Q30: 'United States', Q16: 'Canada', Q408: 'Australia', Q55: 'Netherlands', Q31: 'Belgium', Q36: 'Poland', Q213: 'Czechia', Q28: 'Hungary', Q214: 'Slovakia', Q215: 'Slovenia', Q224: 'Croatia', Q45: 'Portugal', Q27: 'Ireland', Q35: 'Denmark', Q34: 'Sweden', Q20: 'Norway', Q33: 'Finland', Q41: 'Greece', Q218: 'Romania', Q219: 'Bulgaria', Q403: 'Serbia', Q225: 'Bosnia and Herzegovina', Q191: 'Estonia', Q211: 'Latvia', Q37: 'Lithuania', Q32: 'Luxembourg', Q189: 'Iceland', Q347: 'Liechtenstein', Q235: 'Monaco', Q228: 'Andorra', Q43: 'Turkey', Q159: 'Russia', Q212: 'Ukraine', Q96: 'Mexico', Q155: 'Brazil', Q414: 'Argentina', Q298: 'Chile', Q739: 'Colombia', Q419: 'Peru', Q17: 'Japan', Q884: 'South Korea', Q865: 'Taiwan', Q869: 'Thailand', Q252: 'Indonesia', Q928: 'Philippines', Q664: 'New Zealand', Q258: 'South Africa', Q668: 'India', Q833: 'Malaysia', Q334: 'Singapore', Q79: 'Egypt', Q1028: 'Morocco', Q184: 'Belarus', Q221: 'North Macedonia', Q222: 'Albania', Q229: 'Cyprus', Q233: 'Malta', Q236: 'Montenegro', Q733: 'Paraguay', Q750: 'Bolivia', Q77: 'Uruguay', Q800: 'Costa Rica', Q801: 'Israel', Q804: 'Panama', Q878: 'United Arab Emirates' };
const towns = {};
const sites = new Set();
let n = 0;
for (const file of fs.readdirSync(dir).filter(f => /^T_Q\d+\.json$/.test(f))) {
  const country = NAMES[file.slice(2, -5)];
  if (!country) { console.warn('no name for', file); continue; }
  const rows = [];
  for (const [name, lat, lng, website, people] of JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))) {
    let host;
    try { const u = new URL(website); if (!/^https?:$/.test(u.protocol)) continue; host = u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/+$/, ''); } catch { continue; }
    if (/facebook|wikipedia|google\.|instagram|archive\.org/.test(host) || sites.has(host) || website.length > 160) continue;
    sites.add(host);
    rows.push([name, lat, lng, website, people]);
  }
  if (rows.length) { towns[country] = rows; n += rows.length; }
}
fs.writeFileSync('data/towns.json.gz', zlib.gzipSync(JSON.stringify(towns), { level: 9 }));
console.log(`towns: ${n} in ${Object.keys(towns).length} countries,`, fs.statSync('data/towns.json.gz').size, 'bytes');
