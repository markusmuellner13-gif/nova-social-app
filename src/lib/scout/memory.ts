// What the scout remembers between runs.
//
// Its models and running totals live under one key; what it knows about each
// website is spread over shards, so a run reads the few it is about to work on
// instead of everything it ever learned.

import { cacheGet, cacheIncr, cacheSet } from '@/lib/serverCache';
import { OnlineModel, seedLinkModel, type StoredModel } from './model';
import { seedSense, TopicModel } from './topic';

const TTL_S = 180 * 24 * 60 * 60;
const STATE_KEY = 'nova:scout:state:v1';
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
  /** Commons file names of photos of the town; [] = looked, has none. */
  p?: string[];
}

export interface Totals { visits: number; productive: number; events: number; written: number; runs: number }

export interface ScoutState {
  link: OnlineModel;
  topic: TopicModel;
  sense: OnlineModel;
  /** Country → [visits, visits that found events]. */
  countries: Record<string, [number, number]>;
  totals: Totals;
  shard: number;
  /** Where re-reading its own entries left off. */
  recheck: string;
}

interface StoredState {
  link: StoredModel; topic: Record<string, StoredModel>; sense: StoredModel;
  countries: Record<string, [number, number]>; totals: Totals; shard: number; recheck?: string;
}

export async function loadState(): Promise<ScoutState> {
  const raw = await cacheGet<StoredState>(STATE_KEY);
  return {
    link: OnlineModel.from(raw?.link) ?? seedLinkModel(),
    topic: TopicModel.from(raw?.topic),
    sense: OnlineModel.from(raw?.sense) ?? seedSense(),
    countries: raw?.countries ?? {},
    totals: { visits: 0, productive: 0, events: 0, written: 0, runs: 0, ...raw?.totals },
    shard: Number.isInteger(raw?.shard) ? raw!.shard % SHARDS : 0,
    recheck: raw?.recheck ?? '',
  };
}

export async function saveState(s: ScoutState): Promise<void> {
  await cacheSet(STATE_KEY, {
    link: s.link.toJSON(), topic: s.topic.toJSON(), sense: s.sense.toJSON(),
    countries: s.countries, totals: s.totals, shard: s.shard, recheck: s.recheck,
  } satisfies StoredState, TTL_S);
}

export function shardOf(website: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < website.length; i++) { h ^= website.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0) % SHARDS;
}

export type Shard = Record<string, SiteMemory>;
const shardKey = (n: number) => `nova:scout:sites:v1:${n}`;
export const loadShard = async (n: number): Promise<Shard> => (await cacheGet<Shard>(shardKey(n))) ?? {};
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
  if (r.events > 0) return { ...old, u: r.source, y: r.events, f: 0, next: now + 3 * 24 };
  const f = (old?.f ?? 0) + 1;
  const days = Math.min(90, (r.reachable ? 10 : 14) * 2 ** Math.min(3, f - 1));
  // A calendar page that was once good is kept through one empty visit.
  return { ...old, u: f >= 2 ? undefined : old?.u, y: 0, f, next: now + (old?.u && f === 1 ? 4 : days) * 24 };
}
