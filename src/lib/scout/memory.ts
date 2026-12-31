// What the scout remembers between runs.
//
// Its models and running totals live under one key; what it knows about each
// website is spread over shards, so a run reads the few it is about to work on
// instead of everything it ever learned.

import { cacheGet, cacheIncr, cacheSet } from '@/lib/serverCache';
import { OnlineModel, seedLinkModel, type StoredChooser, type StoredModel } from './model';
import { EDITION, freshlySchooled, type Note } from './school';
import { Sense, TopicModel } from './topic';

/**
 * Which way of finding events a "nothing here" was reached with. Raise it when the
 * scout learns to look better: every town it gave up on is then due once more.
 */
export const METHOD = 3;
/** From here on, what was learned about links and countries came from a sound method. */
const KEEP_FROM = 2;
const DIARY_DAYS = 30;

const TTL_S = 180 * 24 * 60 * 60;
const STATE_KEY = 'nova:scout:state:v1';
const NOTES_KEY = 'nova:scout:notes:v1';
export const SHARDS = 64;
const HOUR = 3_600_000;

export interface SiteMemory {
  /** The page its events were on. */
  u?: string;
  /** Hours since the epoch: when to go back. */
  next: number;
  /** Events found last time. */
  y: number;
  /** Visits in a row that found nothing. */
  f: number;
  /** The METHOD of the last visit. */
  m?: number;
}

/** One day's work, kept so that getting better (or worse) can be seen. */
export interface Day { day: string; visits: number; productive: number; written: number; lessons: number; marks?: number | null; wrong?: number | null; junk?: number | null;
  /** Test websites, and on how many of them the best-looking link was the right one. */
  asked?: number; first?: number }

export interface Totals { visits: number; productive: number; events: number; written: number; runs: number }

export interface ScoutState {
  link: OnlineModel;
  topic: TopicModel;
  sense: Sense;
  /** Answers that websites gave it, studied again every run (school.ts). */
  notes: Note[];
  /** Country → [visits, visits that found events]. */
  countries: Record<string, [number, number]>;
  totals: Totals;
  shard: number;
  /** Where re-reading its own entries left off. */
  recheck: string;
  diary: Day[];
  /** The most categories it ever got right in the exam, and how many questions that had. */
  best: { topics: number; junk: number; edition: number } | null;
  /** Where checking stored events left off (check.ts). */
  check: string;
}

interface StoredState {
  link: StoredModel; kinds?: StoredChooser; real?: StoredChooser;
  countries: Record<string, [number, number]>; totals: Totals; shard: number; recheck?: string;
  method?: number; diary?: Day[]; best?: ScoutState['best']; check?: string;
}

export async function loadState(): Promise<ScoutState> {
  const [raw, kept] = await Promise.all([cacheGet<StoredState>(STATE_KEY), cacheGet<Note[]>(NOTES_KEY)]);
  const notes = Array.isArray(kept) ? kept : [];
  // What an older method learned about links and countries is not worth keeping:
  // it was learned from pages it never opened.
  const current = (raw?.method ?? 0) >= KEEP_FROM;
  const topic = TopicModel.from(raw?.kinds), sense = Sense.from(raw?.real);
  // Both or neither: they are taught together, and a new book means going to school again.
  const taught = topic && sense && raw?.method === METHOD && raw.best?.edition === EDITION ? { topic, sense } : null;
  return {
    link: (current ? OnlineModel.from(raw?.link) : null) ?? seedLinkModel(),
    ...(taught ?? freshlySchooled(notes)),
    notes,
    countries: (current ? raw?.countries : null) ?? {},
    totals: { visits: 0, productive: 0, events: 0, written: 0, runs: 0, ...raw?.totals },
    shard: Number.isInteger(raw?.shard) ? raw!.shard % SHARDS : 0,
    recheck: raw?.recheck ?? '',
    diary: raw?.diary ?? [],
    best: taught ? raw?.best ?? null : null,
    check: raw?.check ?? '',
  };
}

export async function saveState(s: ScoutState): Promise<void> {
  await cacheSet(NOTES_KEY, s.notes, TTL_S);
  await cacheSet(STATE_KEY, {
    link: s.link.toJSON(), kinds: s.topic.toJSON(), real: s.sense.toJSON(),
    countries: s.countries, totals: s.totals, shard: s.shard, recheck: s.recheck, method: METHOD, diary: s.diary, best: s.best, check: s.check,
  } satisfies StoredState, TTL_S);
}

export function shardOf(website: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < website.length; i++) { h ^= website.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0) % SHARDS;
}

/** Adds a run to today's line of the diary. */
export function writeDiary(diary: Day[], day: string, run: Omit<Day, 'day'>): Day[] {
  const last = diary.at(-1)?.day === day ? diary.at(-1)! : { day, visits: 0, productive: 0, written: 0, lessons: 0 };
  const plus = (a?: number, b?: number) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0));
  const now: Day = { asked: plus(last.asked, run.asked), first: plus(last.first, run.first), junk: run.junk ?? last.junk, day, visits: last.visits + run.visits, productive: last.productive + run.productive, written: last.written + run.written, lessons: last.lessons + run.lessons, marks: run.marks ?? last.marks, wrong: run.wrong ?? last.wrong };
  return [...diary.filter(d => d.day !== day), now].slice(-DIARY_DAYS);
}

export type Shard = Record<string, SiteMemory>;
const shardKey = (n: number) => `nova:scout:sites:v1:${n}`;
export const loadShard = async (n: number): Promise<Shard> => {
  const shard = (await cacheGet<Shard & Record<string, { p?: unknown }>>(shardKey(n))) ?? {};
  for (const site of Object.values(shard)) delete site.p;   // photos of the town, no longer used
  return shard;
};
export const saveShard = (n: number, s: Shard): Promise<void> => cacheSet(shardKey(n), s, TTL_S);

/**
 * Which shards this run works on. A shared counter hands them out, so two runs
 * at the same time never open the same websites.
 */
export async function takeShards(count: number, state: ScoutState): Promise<number[]> {
  const turn = (await cacheIncr('nova:scout:turn', TTL_S)) ?? Math.floor(state.shard / count) + 1;
  return Array.from({ length: count }, (_, i) => ((turn - 1) * count + i) % SHARDS);
}

export const hours = (at = Date.now()) => Math.floor(at / HOUR);

/** When to look again: soon where there was something, later and later where not. */
export function remember(old: SiteMemory | undefined, r: { source?: string; events: number; reachable: boolean }, now = hours()): SiteMemory {
  if (r.events > 0) return { ...old, u: r.source, y: r.events, f: 0, next: now + 3 * 24, m: METHOD };
  const f = (old?.m === METHOD || old?.u ? old?.f ?? 0 : 0) + 1;
  const days = Math.min(90, (r.reachable ? 10 : 14) * 2 ** Math.min(3, f - 1));
  // A calendar page that was once good is kept through one empty visit.
  return { ...old, u: f >= 2 ? undefined : old?.u, y: 0, f, m: METHOD, next: now + (old?.u && f === 1 ? 4 : days) * 24 };
}
