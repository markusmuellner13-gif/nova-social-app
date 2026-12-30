// What keeps the scout's learning honest.
//
// A model that teaches itself can also teach itself nonsense, and it did: it once
// learned that no link is worth opening. So nothing it learns is taken on trust.
// One real event in five is never used for teaching, only for testing. Before the
// scout may throw anything out on its own judgement it has to show, on those, that
// it doesn't throw out real events; and a lesson that makes it worse is undone.

import type { OnlineModel } from './model';
import { soundsLikeNoEvent, type TopicModel } from './topic';

const MIN_QUESTIONS = 60;
/** More real events than this wrongly thrown out, and it may throw out none. */
const MAX_WRONG = 0.02;
const MAX_WORSE = 0.05;
export const EXAM_SIZE = 400;

/** Is this one of the titles kept back for testing? Always the same answer for the same title. */
export function isExamQuestion(title: string): boolean {
  let h = 5381;
  for (const c of title.trim().toLowerCase()) h = (Math.imul(h, 33) ^ c.charCodeAt(0)) >>> 0;
  return h % 5 === 0;
}

/** The share of real events the model would throw out; null when there are too few to tell. */
export function wronglyRejected(sense: OnlineModel, realEvents: string[]): number | null {
  if (realEvents.length < MIN_QUESTIONS) return null;
  return realEvents.filter(t => soundsLikeNoEvent(sense, t)).length / realEvents.length;
}

export const mayReject = (wrong: number | null): boolean => wrong !== null && wrong <= MAX_WRONG;

/** The share of listings it files under the category their own platform gave them. */
export function topicMarks(topic: TopicModel, questions: { title: string; category: string }[]): number | null {
  if (questions.length < MIN_QUESTIONS) return null;
  return questions.filter(q => topic.classify(q.title) === q.category).length / questions.length;
}

export const gotWorse = (before: number | null, after: number | null): boolean =>
  before !== null && after !== null && after < before - MAX_WORSE;
