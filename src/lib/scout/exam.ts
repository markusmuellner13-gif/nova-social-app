// What keeps the scout's learning honest.
//
// A model that teaches itself can also teach itself nonsense, and it did: it once
// learned that no link is worth opening, and its first exam asked only easy
// questions, so it passed while filing council meetings under music. Now the
// questions are real titles from town websites, the same ones every time, and
// anything it learned that costs it marks is forgotten again.

import type { ExamTitle } from './school';
import type { Sense, TopicModel } from './topic';

/** Of a thousand real events it may throw out at most five: losing one is worse than keeping a notice. */
const MAX_WRONG = 0.005;
const MIN_QUESTIONS = 60;
/** Never called "no event" when it is at least this sure that it is one. */
const NEVER_ABOVE = 0.45;
const SLACK = 0.01;

/** Is this one of the titles kept back for testing? Always the same answer for the same title. */
export function isExamQuestion(title: string): boolean {
  let h = 5381;
  for (const c of title.trim().toLowerCase()) h = (Math.imul(h, 33) ^ c.charCodeAt(0)) >>> 0;
  return h % 5 === 0;
}

/**
 * Below which score the scout may call a title "no event": as high as it can go
 * while throwing out no more than one real event in two hundred. The better it tells
 * them apart, the more it may do. 0 when it has not proved anything: reject nothing.
 */
export function cutoff(sense: Sense, realEvents: string[]): number {
  if (realEvents.length < MIN_QUESTIONS) return 0;
  const scores = realEvents.map(t => sense.score(t)).sort((a, b) => a - b);
  return Math.min(NEVER_ABOVE, scores[Math.floor(scores.length * MAX_WRONG)]);
}

export interface Marks {
  /** Real events filed under a right category, 0 to 1. */
  topics: number;
  /** Entries that are no event and were recognised, by rule or by model. */
  junk: number;
  /** Real events it would have thrown out. */
  lost: number;
}

export function sitExam(
  topic: TopicModel, sense: Sense, exam: ExamTitle[], line: number, byRule: (title: string) => boolean,
): Marks {
  const rejected = (t: string) => byRule(t) || sense.rejects(t, line);
  const real = exam.filter(q => q.real), junk = exam.filter(q => q.junk);
  const share = (list: ExamTitle[], ok: (q: ExamTitle) => boolean) => Math.round(1000 * list.filter(ok).length / Math.max(1, list.length)) / 1000;
  return {
    topics: share(real, q => q.topics.includes(topic.classify(q.title))),
    junk: share(junk, q => rejected(q.title)),
    lost: share(real, q => rejected(q.title)),
  };
}

/**
 * Compared with the best it has ever done, not with the last run: a little worse
 * each time would otherwise pass every time.
 */
export const gotWorse = (best: number | null | undefined, now: number): boolean => typeof best === 'number' && now < best - SLACK;
