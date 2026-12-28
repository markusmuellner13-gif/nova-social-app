// The scout's map: towns and villages around the world that have a website.
// Built from Wikidata by scripts/build-seeds.mjs and shipped with the app.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export interface ScoutTown { city: string; country: string; lat: number; lng: number; website: string; people: number }

type Row = [name: string, lat: number, lng: number, website: string, people: number];

let cached: ScoutTown[] | null = null;

export function scoutTowns(): ScoutTown[] {
  if (cached) return cached;
  const file = path.join(process.cwd(), 'data', 'towns.json.gz');
  const byCountry = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')) as Record<string, Row[]>;
  cached = Object.entries(byCountry).flatMap(([country, rows]) =>
    rows.map(([city, lat, lng, website, people]) => ({ city, country, lat, lng, website, people })));
  return cached;
}
