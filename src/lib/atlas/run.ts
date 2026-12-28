// The atlas: real places worth visiting, all over the world.
//
// data/atlas.json.gz lists 170,000 of them — museums, castles, waterfalls, ski
// areas, beaches, parks — chosen so that every area with something to see is on
// it, not just the famous cities. This works through the list: it asks Wikidata
// for each place's current facts and photo, writes the card, and stores it.
// When the list is done it starts again two months later, which is what keeps
// names, photos and closures up to date.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { ApiPost } from '@/lib/sources/shared';
import { makeUser } from '@/lib/sources/shared';
import { postToRow, upsertEvents, type EventRow } from '@/lib/eventsDb';
import { validateEventPost } from '@/lib/eventValidation';
import { cacheGet, cacheSet } from '@/lib/serverCache';
import { commonsPhoto, isPhotoFile, placeFacts, type PlaceFacts } from './wikidata';

const BATCH = 400;
const PARALLEL = 2;
const TTL_DAYS = 150;
const REFRESH_AFTER_MS = 60 * 24 * 60 * 60 * 1000;
const CURSOR_KEY = 'nova:atlas:cursor:v1';
const CURSOR_TTL_S = 365 * 24 * 60 * 60;
const BATCH_MIN_MS = 25_000;

interface Seed { categories: string[]; places: [qid: number, category: number][] }
interface Cursor { at: number; passStarted: number }

let seed: Seed | null = null;
export function atlasSeed(): Seed {
  return (seed ??= JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(process.cwd(), 'data', 'atlas.json.gz'))).toString('utf8')) as Seed);
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Facts → a feed card. Null when there is nothing honest to show. */
export function placeToPost(f: PlaceFacts, category: string): ApiPost | null {
  if (f.gone || !f.image || !isPhotoFile(f.image) || f.lat === undefined || f.lng === undefined) return null;
  if (/^Q\d+$/.test(f.title)) return null;
  const where = [f.town && f.town !== f.title ? f.town : '', f.country ?? ''].filter(Boolean).join(', ');
  // Only what is known. No adjectives, no "must-see": the photo does that.
  const about = f.about ? `${upperFirst(f.about.replace(/\.$/, ''))}.` : '';
  const facts = [
    where && `📍 ${where}`,
    f.localTitle && `🏷️ ${f.localTitle}`,
    f.since && category !== 'outdoors' && category !== 'snow' && `🏛️ Since ${f.since}`,
    f.elevation && (category === 'snow' || category === 'outdoors') && f.elevation >= 300 && `⛰️ ${f.elevation.toLocaleString('en-GB')} m above sea level`,
    f.website && `🔗 ${f.website}`,
    f.wikipedia && `📖 ${f.wikipedia}`,
  ].filter(Boolean).join('\n');
  let domain: string | undefined;
  try { domain = f.website ? new URL(f.website).hostname : 'wikipedia.org'; } catch { /* none */ }
  const tag = (s: string) => `#${s.replace(/[^\p{L}\p{N}]/gu, '')}`;
  return {
    id: `wd_${f.qid}`,
    user: makeUser(f.title, domain),
    title: f.title,
    image: commonsPhoto(f.image),
    caption: `${about || f.title}\n\n${facts}`,
    likes: 0, comments: 0,
    category,
    hashtags: [f.town && tag(f.town), f.country && tag(f.country), `#${category}`].filter((x): x is string => Boolean(x)),
    timestamp: Date.now(),
    location: { name: f.town && f.town !== f.title ? `${f.title}, ${f.town}` : f.title, lat: f.lat, lng: f.lng },
    saved: false, liked: false, isEvent: false, isAIGenerated: false,
    eventUrl: f.website ?? f.wikipedia ?? `https://www.wikidata.org/wiki/${f.qid}`,
    organizer: f.title,
  };
}

export interface AtlasReport { asked: number; written: number; skipped: number; at: number; total: number; resting?: boolean; errors: string[] }

export async function runAtlas(opts: { budgetMs: number; room: number; from?: number }): Promise<AtlasReport> {
  const end = Date.now() + opts.budgetMs;
  const { categories, places } = atlasSeed();
  const stored = await cacheGet<Cursor>(CURSOR_KEY);
  let cursor: Cursor = stored && Number.isInteger(stored.at) ? stored : { at: 0, passStarted: Date.now() };
  const driven = opts.from !== undefined;
  if (driven) cursor = { ...cursor, at: Math.max(0, opts.from!) };
  if (cursor.at >= places.length && !driven) {
    if (Date.now() - cursor.passStarted < REFRESH_AFTER_MS) {
      return { asked: 0, written: 0, skipped: 0, at: cursor.at, total: places.length, resting: true, errors: [] };
    }
    cursor = { at: 0, passStarted: Date.now() };
  }

  const report: AtlasReport = { asked: 0, written: 0, skipped: 0, at: cursor.at, total: places.length, errors: [] };
  let next = cursor.at;
  const failed: number[] = [];
  let pause = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < places.length && Date.now() < end - BATCH_MIN_MS && report.written < opts.room && report.errors.length < 6) {
      const start = next;
      next += BATCH;
      const batch = places.slice(start, start + BATCH);
      if (pause > Date.now()) await new Promise(r => setTimeout(r, pause - Date.now()));
      try {
        const facts = await placeFacts(batch.map(([q]) => `Q${q}`), Math.min(50_000, Math.max(8_000, end - Date.now() - 6_000)));
        const rows: EventRow[] = [];
        for (const [q, c] of batch) {
          const f = facts.get(`Q${q}`);
          const post = f && placeToPost(f, categories[c]);
          if (!post || !validateEventPost(post).ok) { report.skipped++; continue; }
          rows.push(postToRow(post, 'wd', f.country ?? null, TTL_DAYS));
        }
        report.asked += batch.length;
        report.written += await upsertEvents(rows, { budgetMs: Math.max(4_000, end - Date.now()), chunk: 100 });
      } catch (err) {
        // Asked too much at once: wait, and let the next run do this batch.
        failed.push(start);
        pause = Date.now() + 10_000;
        report.errors.push(err instanceof Error ? err.message : 'failed');
      }
    }
  }));
  // Resume at the first batch that didn't make it; repeating one is harmless.
  report.at = Math.min(places.length, next, ...failed);
  await cacheSet(CURSOR_KEY, { ...cursor, at: report.at } satisfies Cursor, CURSOR_TTL_S);
  return report;
}
