// The learning part of Nova Scout: a small model that is trained, by the scout
// itself, on what it finds.
//
// Honest description: this is online logistic regression over hashed words. It
// is not a language model and cannot write or chat. What it does is learn, from
// thousands of village websites, which link on a page leads to the events and
// what kind of event a title describes — in whatever language those websites
// happen to use — and it gets better at that with every page it opens. It runs
// inside the app, costs nothing per call and depends on no other company's AI.

import { fold } from './dates';
import { wordClues } from './words';

export const DIM = 16384;

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/**
 * Words, plus the beginnings of long ones: German and Finnish glue words
 * together, and "veranstaltungskalender" should share what was learned about
 * "veranstaltungen".
 */
export function features(text: string, prefix = ''): number[] {
  const out = new Set<number>();
  const words = fold(text).split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 1 && !/^\d+$/.test(w));
  for (const w of words.slice(0, 40)) {
    out.add(hash(`${prefix}${w}`) % DIM);
    if (w.length >= 7) out.add(hash(`${prefix}^${w.slice(0, 5)}`) % DIM);
    if (w.length >= 9) out.add(hash(`${prefix}$${w.slice(-6)}`) % DIM);
  }
  return [...out];
}

// One known word has to stand up to dozens of letter pieces: without this "Zumba" was
// recognised and still outvoted.
const CLUE_WEIGHT = 10;

/**
 * A title in more detail: its words, the three- and four-letter pieces they are made
 * of, and what those words are known to mean. The pieces are what carries over to
 * words never seen before: "Sommernachtskonzert", "koncertu", "konserttiin".
 */
export function titleFeatures(title: string): number[] {
  const out = new Set(features(title));
  const words = fold(title).split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 1 && !/^\d+$/.test(w));
  for (const w of words.slice(0, 40)) {
    const framed = `<${w}>`;
    for (const n of [3, 4]) for (let i = 0; i + n <= framed.length; i++) out.add(hash(`#${framed.slice(i, i + n)}`) % DIM);
    for (const clue of wordClues(w)) for (let n = 0; n < CLUE_WEIGHT; n++) out.add(hash(`@${n}${clue}`) % DIM);
  }
  return [...out];
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

export class OnlineModel {
  readonly weights: Float32Array;
  bias: number;
  /** How many examples it has been trained on. */
  seen: number;
  /** Share of recent examples that were a "yes". */
  share: number;

  constructor(weights?: Float32Array, bias = 0, seen = 0, share = 0.2) {
    this.weights = weights ?? new Float32Array(DIM);
    this.bias = bias;
    this.seen = seen;
    this.share = share;
  }

  score(f: number[]): number {
    let z = this.bias;
    for (const i of f) z += this.weights[i];
    return sigmoid(z);
  }

  /** One example. The step shrinks with experience so late noise can't undo it. */
  train(f: number[], label: boolean, importance = 1): void {
    if (f.length === 0) return;
    const rate = Math.max(0.03, 0.4 / Math.sqrt(1 + this.seen / 200)) * importance;
    const step = rate * ((label ? 1 : 0) - this.score(f)) / Math.sqrt(f.length);
    for (const i of f) this.weights[i] = Math.max(-6, Math.min(6, this.weights[i] + step));
    this.bias = Math.max(-4, Math.min(4, this.bias + step * 0.1));
    this.seen++;
  }

  /**
   * Two links from the same website, the better one first. This is how links are
   * learned: a town without any events says nothing about the word "Events", but
   * where one link led to the calendar, it was better than the ones beside it.
   */
  prefer(better: number[], worse: number[], importance = 1): void {
    if (better.length === 0 || worse.length === 0) return;
    const sum = (f: number[]) => f.reduce((z, i) => z + this.weights[i], 0);
    const rate = Math.max(0.03, 0.4 / Math.sqrt(1 + this.seen / 200)) * importance;
    const step = rate * (1 - sigmoid(sum(better) - sum(worse)));
    const move = (f: number[], by: number) => { for (const i of f) this.weights[i] = Math.max(-6, Math.min(6, this.weights[i] + by / Math.sqrt(f.length))); };
    move(better, step);
    move(worse, -step);
    this.seen++;
  }

  toJSON(): StoredModel {
    return { w: packWeights(this.weights), b: this.bias, n: this.seen, s: this.share };
  }

  static from(raw: StoredModel | null | undefined): OnlineModel | null {
    const w = unpackWeights(raw?.w);
    if (!raw || !w || !Number.isFinite(raw.b)) return null;
    return new OnlineModel(w, raw.b, raw.n || 0, Number.isFinite(raw.s) ? raw.s : undefined);
  }
}

/** Two bytes per weight: a thousandth is far finer than the models need. */
function packWeights(weights: Float32Array): string {
  const b = Buffer.alloc(DIM * 2);
  for (let i = 0; i < DIM; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(weights[i] * 1000))), i * 2);
  return b.toString('base64');
}

function unpackWeights(text: unknown): Float32Array | null {
  if (typeof text !== 'string') return null;
  const b = Buffer.from(text, 'base64');
  if (b.byteLength !== DIM * 2) return null;
  return Float32Array.from({ length: DIM }, (_, i) => b.readInt16LE(i * 2) / 1000);
}

/**
 * Picks one of several answers. All of them are learned together, so "Konzert" is
 * not only music but also, by the same lesson, not sport.
 */
export class Chooser {
  readonly weights: Float32Array[];
  readonly bias: number[];
  seen = 0;

  constructor(readonly answers: number, weights?: Float32Array[], bias?: number[], seen = 0) {
    this.weights = weights ?? Array.from({ length: answers }, () => new Float32Array(DIM));
    this.bias = bias ?? Array<number>(answers).fill(0);
    this.seen = seen;
  }

  /** How likely each answer is; together they make 1. */
  odds(f: number[]): number[] {
    const scale = 1 / Math.sqrt(f.length || 1);
    const z = this.weights.map((w, k) => this.bias[k] + scale * f.reduce((s, i) => s + w[i], 0));
    const top = Math.max(...z);
    const e = z.map(x => Math.exp(x - top));
    const sum = e.reduce((x, y) => x + y, 0);
    return e.map(x => x / sum);
  }

  train(f: number[], answer: number, rate: number): void {
    if (f.length === 0) return;
    const odds = this.odds(f), scale = 1 / Math.sqrt(f.length);
    for (let k = 0; k < this.answers; k++) {
      const step = rate * ((k === answer ? 1 : 0) - odds[k]);
      this.bias[k] += step * 0.1;
      const w = this.weights[k];
      // A touch of forgetting keeps one odd lesson from standing for ever.
      for (const i of f) w[i] = Math.max(-30, Math.min(30, w[i] + step * scale - FORGET * rate * w[i]));
    }
    this.seen++;
  }

  toJSON(): StoredChooser { return { w: this.weights.map(packWeights), b: this.bias, n: this.seen }; }

  static from(raw: StoredChooser | null | undefined, answers: number): Chooser | null {
    if (!raw || !Array.isArray(raw.w) || raw.w.length !== answers || !Array.isArray(raw.b) || raw.b.length !== answers || !raw.b.every(Number.isFinite)) return null;
    const w = raw.w.map(unpackWeights);
    return w.every(x => x !== null) ? new Chooser(answers, w as Float32Array[], [...raw.b], raw.n || 0) : null;
  }
}

const FORGET = 1e-4;
export interface StoredChooser { w: string[]; b: number[]; n: number }
export interface StoredModel { w: string; b: number; n: number; s?: number }

// ── Which link leads to the events? ──────────────────────────────────────────
// What the model starts out knowing. Everything after this it learned itself.

const EVENT_WORDS = `veranstaltungen veranstaltung veranstaltungskalender eventkalender events event termine kalender
 calendar whats-on whatson happenings festivals agenda agenda-culturel manifestations evenements evenement sorties
 eventi evento manifestazioni appuntamenti calendario eventos evento agenda-cultural programacao fiestas actividades
 evenementen activiteiten uitagenda wydarzenia imprezy kalendarz akce kalendar udalosti podujatia rendezvenyek programok
 esemenyek prireditve dogodki dogadanja dogadaji manifestacije evenemang kalender arrangementer arrangement tapahtumat
 tapahtumakalenteri evenimente etkinlikler ekdiloseis мероприятия афиша события події sundmused renginiai pasakumi
 イベント 行事 축제 행사 活动 actes esdeveniments ekitaldiak community-events things-to-do kultur freizeit`.split(/\s+/);
const OTHER_WORDS = `mull muell mullkalender muellkalender abfall abfallkalender abfuhr abfuhrtermine entsorgung recycling waste trash
 garbage bin-collection rifiuti raccolta dechets collecte residuos basura afval odpady smieci hulladek amtlich amtliche
 kundmachung kundmachungen amtstafel bekanntmachung gemeinderat gemeinderatssitzung sitzung sitzungen sitzungsprotokoll
 council meetings minutes agenda-minutes consiglio albo pretorio conseil-municipal comptes-rendus pleno gemeenteraad
 datenschutz impressum privacy cookie cookies kontakt contact login anmelden facebook instagram mailto stellen jobs
 karriere careers bauamt formulare forms bills pay permits tax steuern gebuhren archiv archive rueckblick ruckblick
 fotogalerie galerie sprechstunden offnungszeiten arzt notdienst apotheke wahl wahlen election budget tenders`.split(/\s+/);

/** What a link says about itself: its words and its address, kept apart. */
export function linkFeatures(href: string, text: string): number[] {
  let path = href;
  try { const u = new URL(href); path = decodeURIComponent(u.pathname + ' ' + u.search); } catch { /* keep */ }
  return [...new Set([...features(text, 't:'), ...features(path, 'u:')])];
}

export function seedLinkModel(): OnlineModel {
  const m = new OnlineModel(undefined, -2.2);
  const set = (words: string[], w: number) => {
    for (const word of words) for (const p of ['t:', 'u:']) {
      m.weights[hash(p + fold(word)) % DIM] = w;
      for (const part of fold(word).split('-')) if (part.length > 3) m.weights[hash(p + part) % DIM] = w;
    }
  };
  set(EVENT_WORDS, 2.2);
  set(OTHER_WORDS, -3);
  // "agenda" and "calendar" are also what a council calls its meetings.
  for (const p of ['t:', 'u:']) for (const w of ['agenda', 'kalender', 'calendar', 'termine']) m.weights[hash(p + w) % DIM] = 1.6;
  return m;
}
