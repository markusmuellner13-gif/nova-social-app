// Photos for places that came without one.
//
// OpenStreetMap knows where a café is, not what it looks like. This goes back
// over those places in the background and looks in two spots a photo OF THEM can
// be: Wikimedia Commons pictures taken right there that carry the place's name,
// and the place's own website. A picture that merely was taken nearby is not
// used; the aerial view of the exact spot (lib/aerial) is the better answer then.

import { isPhotoFile, commonsPhoto } from '@/lib/atlas/wikidata';
import { fetchSitePhoto, isDirectoryUrl } from '@/lib/sources/venuePhoto';
import { readBarePlaces, savePhoto } from '@/lib/eventsDb';
import { cacheGet, cacheSet } from '@/lib/serverCache';
import { fold } from '@/lib/scout/dates';

const CURSOR_KEY = 'nova:photos:cursor:v1';
const PARALLEL = 3;
const PAGE = 100;
const RADIUS_M = 250;
const REST_MS = 14 * 24 * 60 * 60 * 1000;
// Stop starting places this long before the budget ends: one slow place takes ~35 s.
const WIND_DOWN_MS = 40_000;
const UA = 'NovaBot/1.0 (+https://nova-phi-liart.vercel.app)';

// Words that say what a place is, not which one it is.
const GENERIC = new Set(('restaurant ristorante restaurante gasthaus gasthof hotel hostel pension apartment apartments cafe caffe coffee kaffee '
  + 'bar pub club bistro pizzeria trattoria osteria brasserie bakery backerei shop store markt market supermarkt museum museo musee gallery galerie galleria '
  + 'park garden garten jardin playground spielplatz sport sports center centre centro zentrum club studio gym fitness beach strand trail haus house '
  + 'kirche church eglise iglesia chiesa theater theatre teatro kino cinema the der die das les los las del della and und city stadt town village old alte neue new '
  + 'grand royal central').split(' '));

/** True when a file's name says it shows this very place. */
export function namesThePlace(file: string, title: string, city = ''): boolean {
  const words = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const town = new Set(words(city));
  const own = words(title).filter(w => w.length >= 3 && !GENERIC.has(w) && !town.has(w) && !/^\d+$/.test(w));
  // One short word ("Leo", "Blue") is in too many file names to prove anything.
  if (own.length === 0 || (own.length === 1 && own[0].length < 5)) return false;
  const name = new Set(words(file.replace(/\.[a-z]+$/i, '')));
  return own.every(w => name.has(w));
}

let quietUntil = 0;

/** Commons rations how fast one address may ask. When it says so: wait, ask again. */
async function commonsNearby(lat: number, lng: number): Promise<string[]> {
  for (let attempt = 0; ; attempt++) {
    const wait = quietUntil - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    try { return await askCommons(lat, lng); } catch (err) {
      if (attempt >= 2) throw err;
      quietUntil = Date.now() + 3_000 * (attempt + 1);
    }
  }
}

async function askCommons(lat: number, lng: number): Promise<string[]> {
  const q = new URLSearchParams({
    action: 'query', list: 'geosearch', gscoord: `${lat}|${lng}`, gsradius: String(RADIUS_M),
    gslimit: '200', gsnamespace: '6', format: 'json',
  });
  const res = await fetch(`https://commons.wikimedia.org/w/api.php?${q}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`commons ${res.status}`);
  const data = (await res.json()) as { query?: { geosearch?: { title: string }[] }; error?: { code: string } };
  if (data.error) throw new Error(`commons ${data.error.code}`);
  return (data.query?.geosearch ?? []).map(g => g.title.replace(/^File:/, ''));
}

export interface PhotoReport { looked: number; found: number; fromCommons: number; fromSites: number; at: string; resting?: boolean; errors: number; lastError?: string }

export async function huntPhotos(budgetMs: number): Promise<PhotoReport> {
  const end = Date.now() + budgetMs;
  const cursor = (await cacheGet<{ at: string; doneAt?: number }>(CURSOR_KEY)) ?? { at: '' };
  const report: PhotoReport = { looked: 0, found: 0, fromCommons: 0, fromSites: 0, at: cursor.at, errors: 0 };
  if (cursor.doneAt) {
    if (Date.now() - cursor.doneAt < REST_MS) return { ...report, resting: true };
    report.at = '';
  }
  let doneAt: number | undefined;
  while (Date.now() < end - WIND_DOWN_MS && report.errors < 30) {
    const places = await readBarePlaces(report.at, PAGE);
    if (places.length === 0) { doneAt = Date.now(); break; }
    const queue = [...places];
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      // The clock is checked per place, not per page: a hundred slow ones ran past
      // the function's limit, and being killed there lost the position as well.
      while (queue.length > 0 && Date.now() < end - WIND_DOWN_MS) {
        const post = queue.shift()!;
        report.at = post.id;   // taken in id order, and every place taken is finished
        const at = post.location;
        if (!at) continue;
        report.looked++;
        let image = '';
        try {
          const file = (await commonsNearby(at.lat, at.lng))
            .find(f => isPhotoFile(f) && namesThePlace(f, post.title ?? '', at.name.split(',').pop()));
          if (file) { image = commonsPhoto(file); report.fromCommons++; }
        } catch (err) { report.errors++; report.lastError = err instanceof Error ? err.message : 'failed'; }
        if (!image && post.eventUrl && /^https?:/.test(post.eventUrl) && !isDirectoryUrl(post.eventUrl)) {
          image = (await fetchSitePhoto(post.eventUrl, 4_000).catch(() => null)) ?? '';
          if (image) report.fromSites++;
        }
        if (image && await savePhoto(post, image)) report.found++;
      }
    }));
  }
  await cacheSet(CURSOR_KEY, { at: report.at, ...(doneAt ? { doneAt } : {}) }, 120 * 24 * 60 * 60);
  return report;
}
