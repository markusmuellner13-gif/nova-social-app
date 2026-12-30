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
   * One example where "no" is far more common than "yes". Nine links in ten lead
   * to no events, even good ones. Taught plainly, the model concluded that no link
   * is worth opening: after 500 lessons "Events" had gone from 0.90 to 0.16, and the
   * scout stopped looking. Here both answers carry the same total weight, so a
   * score says "better or worse than the usual link".
   */
  trainBalanced(f: number[], label: boolean): void {
    if (f.length === 0) return;
    this.share += ((label ? 1 : 0) - this.share) * 0.01;
    const share = Math.max(0.05, Math.min(0.95, this.share));
    this.train(f, label, label ? 0.5 / share : 0.5 / (1 - share));
  }

  toJSON(): StoredModel {
    // Two bytes per weight: a thousandth is far finer than the model needs.
    const b = Buffer.alloc(DIM * 2);
    for (let i = 0; i < DIM; i++) b.writeInt16LE(Math.round(this.weights[i] * 1000), i * 2);
    return { w: b.toString('base64'), b: this.bias, n: this.seen, s: this.share };
  }

  static from(raw: StoredModel | null | undefined): OnlineModel | null {
    if (!raw || typeof raw.w !== 'string') return null;
    const b = Buffer.from(raw.w, 'base64');
    if (b.byteLength !== DIM * 2) return null;
    const w = new Float32Array(DIM);
    for (let i = 0; i < DIM; i++) w[i] = b.readInt16LE(i * 2) / 1000;
    if (!Number.isFinite(raw.b)) return null;
    return new OnlineModel(w, raw.b, raw.n || 0, Number.isFinite(raw.s) ? raw.s : undefined);
  }
}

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
