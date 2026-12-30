// Nova Scout — the app's own AI for finding things to do.
//
// Each run it picks the town websites most worth opening right now, finds and
// reads their events, stores them, and learns: which links lead to events,
// which titles aren't events, what kind of event a title describes, and which
// countries' websites repay a visit. Nothing here calls another company's AI.
// See docs/NOVA_SCOUT.md.

import type { ApiPost } from '@/lib/sources/shared';
import { fetchOgImage, haversineKm, todayStr } from '@/lib/sources/shared';
import { toApiPost, type CrawledEvent } from '@/lib/sources/webCrawler';
import { validateBatch } from '@/lib/eventValidation';
import { curate } from '@/lib/brain/curator';
import type { Town } from '@/lib/brain/towns';
import { deleteEvents, dropStored, postToRow, readUpcoming, readTopicExamples, storedIds, upsertEvents, type EventRow } from '@/lib/eventsDb';
import { commonsPhoto, townPhotos } from '@/lib/atlas/wikidata';
import { features, linkFeatures, OnlineModel, seedLinkModel } from './model';
import { hours, loadShard, loadState, METHOD, remember, saveShard, saveState, shardOf, SHARDS, takeShards, writeDiary, type Shard } from './memory';
import { checkEvents } from './check';
import { EXAM_SIZE, gotWorse, isExamQuestion, mayReject, topicMarks, wronglyRejected } from './exam';
import { isCancelled, isNotAnEvent, soundsLikeNoEvent, TOPICS, TopicModel } from './topic';
import { scoutTowns, type ScoutTown } from './towns';
import { visitSite, type VisitResult } from './visit';

const PARALLEL = 24;
const SHARDS_PER_RUN = 2;
// A run with little left to do takes on further groups instead of stopping early.
const ENOUGH_WORK = 1_200;
const MOST_SHARDS = 8;
const NEAR_USERS_KM = 25;
const MAX_EVENTS_PER_SITE = 40;
const POSTER_LOOKUPS = 6;
// A visit is at most five pages and a robots file; nothing starts later than this.
const LAST_START_BEFORE_END_MS = 75_000;
// Of that, the last stretch is for storing and for checking what is already stored.
const CHECK_MS = 30_000;
const CHECK_DAYS = 8;
const LEAST_CONFIDENCE = 0.3;

/** What a site is worth right now. Higher goes first; below 0 is not due. */
export function priority(
  town: ScoutTown, known: { next: number; y: number; m?: number } | undefined, countryRate: number, nearUsers: boolean, now: number, random: number,
): number {
  if (known && !known.y && known.m !== METHOD) known = undefined;
  if (known && known.next > now) return -1;
  const wanted = nearUsers ? 5 : 0;
  if (known?.y) return wanted + 3 + Math.min(1, known.y / 40);
  // Never seen, or came up empty: by how well its country does, how many people
  // live there, and a good share of chance — a scout that only goes where it
  // has already been finds nothing new.
  return wanted + (known ? 0 : 0.6) + countryRate + Math.log10(Math.max(10, town.people)) / 8 + random * 0.8;
}

/**
 * How far ahead to collect. With the table nearly full, next week's market is worth
 * more than next summer's: the later ones are picked up when their time comes.
 */
export function daysAhead(room: number): number {
  return room >= 20_000 ? 200 : room >= 8_000 ? 90 : room >= 2_000 ? 45 : 21;
}

/** What still fits: everything already stored (an update takes no room), then new ones. */
export function fitting<T extends { id: string }>(rows: T[], stored: Set<string>, room: number): T[] {
  let left = Math.max(0, room);
  return rows.filter(r => stored.has(r.id) || left-- > 0);
}

/** Thompson-style guess at a country's hit rate: sure of itself only with data. */
export function guessRate([visits, hits]: [number, number] = [0, 0], random = Math.random()): number {
  const mean = (hits + 1) / (visits + 2);
  const spread = Math.sqrt((mean * (1 - mean)) / (visits + 3));
  return Math.max(0, Math.min(1, mean + (random * 2 - 1) * 1.5 * spread));
}

/** A crest or banner that sits on every entry is not a photo of any of them. */
export function dropSharedPictures(events: CrawledEvent[]): CrawledEvent[] {
  const titles = new Map<string, Set<string>>();
  for (const e of events) if (e.image) (titles.get(e.image) ?? titles.set(e.image, new Set()).get(e.image)!).add(e.name);
  return events.map(e => (e.image && titles.get(e.image)!.size > 1 ? { ...e, image: undefined } : e));
}

/** One bare word on many days is a service ("Papier", "avvisi"), not a programme. */
export function dropRoutine(events: CrawledEvent[]): CrawledEvent[] {
  const times = new Map<string, number>();
  for (const e of events) times.set(e.name, (times.get(e.name) ?? 0) + 1);
  return events.filter(e => /\s/.test(e.name.trim()) || times.get(e.name) === 1);
}

async function addPosters(events: CrawledEvent[], source: string): Promise<void> {
  const need = events.filter(e => !e.image && e.url && e.url !== source).slice(0, POSTER_LOOKUPS);
  await Promise.all(need.map(async e => { e.image = (await fetchOgImage(e.url, 3_500)) ?? undefined; }));
}

function toPosts(events: CrawledEvent[], town: ScoutTown, source: string, topic: TopicModel, ahead: number): ApiPost[] {
  const last = new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
  const posts: ApiPost[] = [];
  for (const [i, e] of events.entries()) {
    if (e.startDate.slice(0, 10) > last) continue;
    const until = e.endDate && e.endDate > e.startDate ? ` Runs until ${e.endDate.slice(0, 10)}.` : '';
    const about = e.description && e.description !== e.name ? `${e.description}${until}` : until ? `${e.name}.${until}` : '';
    const post = toApiPost(
      { ...e, description: about, url: e.url || source, image: e.image?.replace(/^http:/, 'https:'), organizer: e.organizer || town.city, locality: undefined },
      i, town.city, town.country, town.lat, town.lng, topic.classify(e.name, e.description),
    );
    if (post) posts.push(post);
  }
  return posts;
}

export interface ScoutReport {
  visited: number; reachable: number; productive: number; events: number; written: number;
  lessons: number; topicLessons: number; withPhoto: number; due: number; sites: number; shards: number[];
  /** Entries from earlier runs that it now knows are no events. */
  takenBack: number;
  /** Stored events looked up again on their own pages. */
  checked: { confirmed: number; unsure: number; cancelled: number; moved: number };
  /** Exam results, 0 to 1: categories it got right, real events it would have thrown out. */
  marks: number | null; wrong: number | null;
  /** Lessons it had to forget because they made it worse. */
  undone: string[];
  /** How far ahead it collected: less when the table is nearly full. */
  daysAhead: number;
  /** What the model now makes of a link that just says "Events", 0 to 1. */
  confidence: number;
  examples: string[]; totals: Record<string, number>;
}

export async function runScout(opts: { budgetMs: number; people: Town[]; room: number; nearRoom?: number }): Promise<ScoutReport> {
  const started = Date.now();
  const end = started + opts.budgetMs;
  const state = await loadState();
  const today = todayStr();
  const now = hours();

  // ── School ────────────────────────────────────────────────────────────────
  // Ticket platforms say what kind of event each listing is. Those labels teach
  // the classifier the words it then recognises on a village notice board.
  let topicLessons = 0;
  const undone: string[] = [];
  const topicBefore = state.topic.toJSON(), linkBefore = state.link.toJSON();
  const questions: { title: string; category: string }[] = [], lessons: { title: string; category: string }[] = [];
  for (const { title, category } of await readTopicExamples([...TOPICS], 600).catch(() => [])) (isExamQuestion(title) ? questions : lessons).push({ title, category });
  const marksBefore = topicMarks(state.topic, questions);
  for (const { title, category } of lessons) {
    state.topic.train(title, category);
    state.sense.train(features(title), true, 0.5);
    topicLessons++;
  }

  let marks = topicMarks(state.topic, questions);
  if (gotWorse(marksBefore, marks)) { state.topic = TopicModel.from(topicBefore); marks = marksBefore; undone.push('topics'); }
  // Only a model that recognises real events may call something "no event".
  const realEvents = () => [...questions.map(q => q.title), ...state.exam];
  const wrong = wronglyRejected(state.sense, realEvents());
  const trusted = mayReject(wrong);

  // ── Choosing where to go ──────────────────────────────────────────────────
  const towns = scoutTowns();
  const shardIds: number[] = [];
  const shards = new Map<number, Shard>();
  const rates = new Map<string, number>();
  const rate = (c: string) => { if (!rates.has(c)) rates.set(c, guessRate(state.countries[c])); return rates.get(c)!; };
  const isNear = (town: ScoutTown) => opts.people.some(p => Math.abs(p.lat - town.lat) < 0.4 && haversineKm(p.lat, p.lng, town.lat, town.lng) < NEAR_USERS_KM);
  const dueIn = (ids: number[]) => towns
    .filter(t => ids.includes(shardOf(t.website)))
    .map(town => {
      const near = isNear(town);
      return { town, near, p: priority(town, shards.get(shardOf(town.website))![town.website], rate(town.country), near, now, Math.random()) };
    })
    .filter(x => x.p >= 0);
  const queue: ReturnType<typeof dueIn> = [];
  while (queue.length < ENOUGH_WORK && shardIds.length < MOST_SHARDS) {
    const more = (await takeShards(SHARDS_PER_RUN, state)).filter(n => !shards.has(n));
    if (more.length === 0) break;
    for (const [n, s] of await Promise.all(more.map(async n => [n, await loadShard(n)] as const))) shards.set(n, s);
    shardIds.push(...more);
    queue.push(...dueIn(more));
    state.shard = (state.shard + SHARDS_PER_RUN) % SHARDS;
  }
  queue.sort((a, b) => b.p - a.p);

  const ahead = daysAhead(opts.room);
  const report: ScoutReport = {
    visited: 0, reachable: 0, productive: 0, events: 0, written: 0, lessons: 0, topicLessons, withPhoto: 0, takenBack: 0,
    checked: { confirmed: 0, unsure: 0, cancelled: 0, moved: 0 }, marks, wrong, undone,
    due: queue.length, sites: towns.length, shards: shardIds, examples: [], totals: {}, daysAhead: ahead, confidence: 0,
  };

  // ── Going ─────────────────────────────────────────────────────────────────
  const found: { town: ScoutTown; near: boolean; posts: ApiPost[] }[] = [];
  let used = 0;
  let next = 0;
  const store = async (batch: typeof found) => {
    await addTownPhotos(batch, shards).catch(() => {});
    const toRows = (some: typeof found): EventRow[] => some.flatMap(({ town, posts }) => {
      const { valid } = validateBatch(posts, { cityLat: town.lat, cityLng: town.lng, maxKm: 60 });
      return curate(valid).kept.map(p => postToRow(p, 'scout', town.country));
    });
    // Towns near the people who use the app come first, and have some room of their own.
    const near = toRows(batch.filter(b => b.near)), far = toRows(batch.filter(b => !b.near));
    let rows = [...near, ...far];
    if (opts.room - used < rows.length) {
      const stored = await storedIds(rows.map(r => r.id));
      const nearFits = fitting(near, stored, opts.room + (opts.nearRoom ?? 0) - used);
      rows = [...nearFits, ...fitting(far, stored, opts.room - used - nearFits.filter(r => !stored.has(r.id)).length)];
      used += rows.filter(r => !stored.has(r.id)).length;
    } else used += rows.length;
    report.withPhoto += rows.filter(r => r.image).length;
    report.written += await upsertEvents(rows, { budgetMs: Math.max(3_000, end - Date.now()) });
  };
  let storing: Promise<void> = Promise.resolve();

  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < queue.length && Date.now() < end - LAST_START_BEFORE_END_MS) {
      const { town, near } = queue[next++];
      const shard = shards.get(shardOf(town.website))!;
      let r: VisitResult;
      try {
        r = await visitSite({ website: town.website, country: town.country, today, known: shard[town.website]?.u }, state.link);
      } catch { continue; }
      report.visited++;
      if (r.reachable) report.reachable++;
      report.lessons += r.lessons;
      for (const t of r.rejected) if (!isCancelled(t)) state.sense.train(features(t), false);
      const likely = dropRoutine(r.events).filter(e => !isNotAnEvent(e.name, e.startDate));
      const events = likely.filter(e => !(trusted && soundsLikeNoEvent(state.sense, e.name))).slice(0, MAX_EVENTS_PER_SITE);
      // From before the model had its say: what it wrongly rejects is what it must hear about.
      if (r.published > 0) for (const e of likely.slice(0, 5)) {
        if (!isExamQuestion(e.name)) state.sense.train(features(e.name), true);
        else if (!state.exam.includes(e.name)) state.exam.push(e.name);
      }

      shard[town.website] = remember(shard[town.website], { source: r.source, events: events.length, reachable: r.reachable }, now);
      const c = (state.countries[town.country] ??= [0, 0]);
      c[0]++;
      if (events.length === 0) continue;
      c[1]++;
      report.productive++;
      report.events += events.length;
      await addPosters(events, r.source ?? town.website);
      const posts = toPosts(dropSharedPictures(events), town, r.source ?? town.website, state.topic, ahead);
      if (posts.length === 0) continue;
      if (report.examples.length < 12) report.examples.push(`${town.city}: ${posts[0].title} (${posts[0].eventDateRaw}, ${posts[0].category})`);
      found.push({ town, near, posts });
      // Written in batches along the way, so a run that is cut short has still
      // delivered most of what it found. One writer at a time.
      if (found.length >= 25) { const batch = found.splice(0); storing = storing.then(() => store(batch)).catch(() => {}); }
    }
  }));
  await storing;
  if (found.length) await store(found).catch(() => {});

  // ── Second thoughts ───────────────────────────────────────────────────────
  // Read again, with what it knows now, some of what it stored earlier.
  const stillTrusted = trusted && mayReject(wronglyRejected(state.sense, realEvents()));
  const again = await dropStored('nova_', 'scout', state.recheck, r =>
    isNotAnEvent(r.title ?? '', r.event_date_raw ?? '') || (stillTrusted && soundsLikeNoEvent(state.sense, r.title ?? ''))).catch(() => null);
  if (again) { state.recheck = again.next; report.takenBack = again.dropped; }

  // ── Is it still true? ─────────────────────────────────────────────────────
  const soon = await readUpcoming('scout', state.check, CHECK_DAYS).catch(() => null);
  if (soon) {
    const countryOf = new Map(soon.posts.map(p => [p.post.id, p.country]));
    const c = await checkEvents(soon.posts.map(p => p.post), today, Math.min(Date.now() + CHECK_MS, end - 8_000));
    report.checked = { confirmed: c.confirmed, unsure: c.unsure, cancelled: await deleteEvents(c.cancelled), moved: 0 };
    report.checked.moved = await upsertEvents(c.moved.map(p => postToRow(p, 'scout', countryOf.get(p.id))), { budgetMs: 5_000 });
    state.check = soon.next;
  }

  // ── Remembering ───────────────────────────────────────────────────────────
  const t = state.totals;
  t.visits += report.visited; t.productive += report.productive; t.events += report.events; t.written += report.written; t.runs++;
  state.diary = writeDiary(state.diary, today, { visits: report.visited, productive: report.productive, written: report.written, lessons: report.lessons, marks, wrong });
  report.confidence = confidence(state.link);
  if (report.confidence < LEAST_CONFIDENCE) {
    const before = OnlineModel.from(linkBefore);
    state.link = before && confidence(before) >= LEAST_CONFIDENCE ? before : seedLinkModel();
    undone.push('links');
  }
  state.exam = state.exam.slice(-EXAM_SIZE);
  await Promise.all([saveState(state), ...shardIds.map(n => saveShard(n, shards.get(n)!))]);
  report.totals = { ...t, linkLessons: state.link.seen, topicLessons: state.topic.seen, senseLessons: state.sense.seen };
  return report;
}

/** How promising a plain "Events" link looks, over several languages. Watched, because it once fell to nothing. */
export function confidence(link: OnlineModel): number {
  const words = ['Events', 'Veranstaltungen', 'Eventos', 'Akce', 'Eventi', 'Agenda'];
  return Math.round(100 * words.reduce((sum, w) => sum + link.score(linkFeatures(`/${w}`, w)), 0) / words.length) / 100;
}

/**
 * An event without a picture of its own gets a photo of the town it is in —
 * said to be exactly that on the card (`imageOf`), never passed off as the event.
 */
async function addTownPhotos(batch: { town: ScoutTown; posts: ApiPost[] }[], shards: Map<number, Shard>): Promise<void> {
  const memory = (t: ScoutTown) => shards.get(shardOf(t.website))?.[t.website];
  const bare = batch.filter(b => b.posts.some(p => !p.image));
  const unknown = bare.filter(b => memory(b.town)?.p === undefined).map(b => b.town.website);
  if (unknown.length) {
    const photos = await townPhotos(unknown);
    if (photos) for (const w of unknown) { const m = shards.get(shardOf(w))?.[w]; if (m) m.p = photos.get(w) ?? []; }
  }
  for (const { town, posts } of bare) {
    const files = memory(town)?.p;
    if (!files?.length) continue;
    // Which one is fixed by the event's id, so it doesn't change on the next visit.
    for (const p of posts) if (!p.image) { p.image = commonsPhoto(files[[...p.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % files.length]); p.imageOf = town.city; }
  }
}
