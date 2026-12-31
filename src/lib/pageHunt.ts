// The hourly search for real photos on the pages events and places came from.
//
// Website by website, so that a picture which stands on every page of a site is
// recognised as furniture (see lib/pagePhoto.ts). Websites near the people who use
// the app come first, the others in random order. Every row is searched once and
// marked, so the list gets shorter until only new arrivals are on it.

import { photosOnSite } from '@/lib/pagePhoto';
import { readPhotoless, savePagePhotos, type PhotolessRow } from '@/lib/eventsDb';
import { haversineKm } from '@/lib/sources/shared';

const PARALLEL = 24;
const NEAR_KM = 30;
const PAGES_PER_SITE = 60;
// A website is not started later than this before the end, and stops asking earlier.
const LAST_START_MS = 45_000, LAST_PAGE_MS = 30_000;

export interface PageHuntReport { waiting: number; sites: number; looked: number; found: number; saved: number }

interface Site { key: string; place: boolean; rows: PhotolessRow[]; rank: number }

export function groupBySite(rows: PhotolessRow[], people: { lat: number; lng: number }[], random = Math.random): Site[] {
  const sites = new Map<string, Site>();
  for (const row of rows) {
    const url = /^https?:\/\//i.test(row.url) ? row.url : `https://${row.url}`;
    let origin: string;
    try { origin = new URL(url).origin; } catch { continue; }
    const place = row.id.startsWith('osm_');
    const key = `${place ? 'place' : 'event'} ${origin}`;
    let site = sites.get(key);
    if (!site) sites.set(key, site = { key, place, rows: [], rank: random() });
    site.rows.push({ ...row, url });
    const { lat, lng } = row;
    if (site.rank < 1 && lat !== null && lng !== null && people.some(p => Math.abs(p.lat - lat) < 0.5 && haversineKm(p.lat, p.lng, lat, lng) < NEAR_KM)) site.rank += 1;
  }
  return [...sites.values()].sort((a, b) => b.rank - a.rank);
}

export async function huntOnPages(people: { lat: number; lng: number }[], end: number): Promise<PageHuntReport> {
  const rows = await readPhotoless();
  const queue = groupBySite(rows, people);
  const report: PageHuntReport = { waiting: rows.length, sites: 0, looked: 0, found: 0, saved: 0 };
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (queue.length > 0 && Date.now() < end - LAST_START_MS) {
      const site = queue.shift()!;
      try {
        const found = await photosOnSite(site.rows, { place: site.place, limit: PAGES_PER_SITE, deadline: end - LAST_PAGE_MS });
        report.sites++;
        report.looked += found.size;
        for (const image of found.values()) if (image) report.found++;
        // In two steps: `+= await` reads the total before the wait and loses what others added.
        const saved = await savePagePhotos(found);
        report.saved += saved;
      } catch { /* the next website */ }
    }
  }));
  return report;
}
