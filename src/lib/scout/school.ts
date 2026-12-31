// The scout's school book, and how it studies.
//
// lessons.json holds real titles from town websites in some forty countries, sorted
// by hand. `teach` is for learning. `exam` comes from other towns and is only ever
// used for testing (exam.ts): never teach from it.
//
// Letters: m music, s sports, a art, f food, c community, y fitness, o outdoors,
// e plain event, x no event at all. An exam title may have several right answers.

import book from './lessons.json';
import { fold } from './dates';
import { Sense, TopicModel } from './topic';
import { NO_EVENT_WORDS, TOPIC_WORDS, type Topic } from './words';

const TOPIC_OF_LETTER: Record<string, Topic> = { m: 'music', s: 'sports', a: 'art', f: 'food', c: 'community', y: 'fitness', o: 'outdoors' };

export interface ExamTitle { title: string; topics: string[]; /** Certainly an event; certainly none. */ real: boolean; junk: boolean }

export const EXAM: ExamTitle[] = book.exam.map(([title, letters]) => ({
  title, topics: [...letters].map(l => TOPIC_OF_LETTER[l] ?? (l === 'e' ? 'events' : 'none')), real: !letters.includes('x'), junk: letters === 'x',
}));

type Lesson = [title: string, letter: string, weight: number];

/** What websites themselves said an event was: the pages the scout adds to its book. */
export type Note = [title: string, letter: string];
const NOTE_WEIGHT = 0.5;
export const NOTES_KEPT = 4_000;
const LETTER_OF = Object.fromEntries(Object.entries(TOPIC_OF_LETTER).map(([l, t]) => [t, l])) as Record<Topic, string>;
const EXAM_TITLES = new Set(EXAM.map(q => fold(q.title)));

/** Exam questions are never taught, wherever they turn up. */
export const mayTeach = (title: string): boolean => !EXAM_TITLES.has(fold(title));

/** Adds what is new; the oldest go when it is full. */
export function takeNotes(notes: Note[], told: { title: string; topic: Topic }[]): Note[] {
  const known = new Map(notes.map(n => [fold(n[0]), n]));
  for (const { title, topic } of told) if (mayTeach(title)) known.set(fold(title), [title.slice(0, 120), LETTER_OF[topic]]);
  return [...known.values()].slice(-NOTES_KEPT);
}
const LESSONS: Lesson[] = [
  ...book.teach.map(([title, letter]): Lesson => [title, letter, 1]),
  ...Object.entries(TOPIC_OF_LETTER).flatMap(([letter, t]) => TOPIC_WORDS[t].split(/\s+/).map((w): Lesson => [w, letter, 0.5])),
];
/**
 * Changes whenever the book, the words or the exam do. What was learned and the best
 * marks belong to one edition: held against the old marks, a better book could be
 * undone run after run.
 */
export const EDITION = [...JSON.stringify([LESSONS, EXAM, NO_EVENT_WORDS])].reduce((h, c) => (Math.imul(h, 33) ^ c.charCodeAt(0)) >>> 0, 5381);
const FIRST_TIME = 12;
const RATE = 3;
/** Repeating the book every run keeps what it picks up outside from drowning it. */
const REPEAT_RATE = 0.4;

/** Always the same order for the same round, so studying can be repeated exactly. */
function shuffled<T>(list: T[], round: number): T[] {
  let s = 7919 * (round + 1);
  const next = () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s; };
  return list.map(x => [next(), x] as const).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
}

/** The book and the notes once through, or, for a scout that knows nothing yet, until it sticks. */
export function study(topic: TopicModel, sense: Sense, notes: Note[] = [], repeat = true): void {
  const lessons = [...LESSONS, ...notes.map(([title, letter]): Lesson => [title, letter, NOTE_WEIGHT])];
  for (let round = 0; round < (repeat ? 1 : FIRST_TIME); round++) {
    const rate = repeat ? REPEAT_RATE : RATE / (1 + round * 0.4);
    for (const [title, letter, weight] of shuffled(lessons, repeat ? topic.seen : round)) {
      if (TOPIC_OF_LETTER[letter]) topic.train(title, TOPIC_OF_LETTER[letter], rate * weight);
      sense.train(title, letter !== 'x', rate * weight * (letter === 'x' ? 1.5 : 1));
    }
  }
}

export function freshlySchooled(notes: Note[] = []): { topic: TopicModel; sense: Sense } {
  const topic = new TopicModel(), sense = new Sense();
  study(topic, sense, notes, false);
  return { topic, sense };
}
