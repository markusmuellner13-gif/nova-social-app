// Checking its own work: is what the app shows still true?
//
// Events move and get cancelled after they were found. This opens the page an
// event came from once more and compares. It only acts on what the page plainly
// says: the word "cancelled" right at the title, or one new date in the page's own
// published data. A page that is gone, changed or slow proves nothing about the
// event, so the event stays.

import type { ApiPost } from '@/lib/sources/shared';
import { extractEventsFromHtml, longDate } from '@/lib/sources/webCrawler';
import { decodeEntities } from '@/lib/htmlEntities';
import { findDates, fold } from './dates';
import { isCancelled } from './topic';
import { getPage, getRobots, type Robots } from './web';

export type Verdict =
  | { is: 'confirmed' | 'cancelled' | 'unsure' }
  | { is: 'moved'; date: string; time: string };

const NEXT_TO_TITLE = 26;
const plain = (s: string) => fold(decodeEntities(s)).replace(/\s+/g, ' ').trim();

export function judge(html: string, event: { title: string; date: string }, today: string): Verdict {
  const title = plain(event.title).replace(/(?:\.\.\.|…)$/, '').trim();
  if (title.length < 5) return { is: 'unsure' };
  const text = plain(html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '));

  const published = extractEventsFromHtml(html).filter(e => plain(e.name) === title && /^\d{4}-\d\d-\d\d/.test(e.startDate));
  const dates = [...new Set(published.map(e => e.startDate.slice(0, 10)))];
  // A weekly course publishes only its next session; the later ones stand in the
  // text. A day the page still names anywhere is not one the event has left.
  if (dates.length && !dates.includes(event.date) && !findDates(text, { today }).some(d => d.date === event.date)) {
    const coming = dates.filter(d => d >= today);
    const series = /(?:^|[^\p{L}])(?:kurs|course|class|training|treff|weekly|wochentlich|jeden|every|corso|cours|kurz)|kurs(?![\p{L}])/u.test(title);
    if (!series && dates.length === 1 && coming.length === 1) return { is: 'moved', date: coming[0], time: published[0].startDate.slice(11, 16) };
    return { is: 'unsure' };
  }

  const at: number[] = [];
  for (let i = text.indexOf(title); i >= 0 && at.length < 20; i = text.indexOf(title, i + title.length)) at.push(i);
  if (at.length === 0) return { is: 'unsure' };
  // On a list the neighbour may be the cancelled one, so every mention has to say so.
  const marked = (i: number) => isCancelled(text.slice(Math.max(0, i - NEXT_TO_TITLE), i)) || isCancelled(text.slice(i + title.length, i + title.length + NEXT_TO_TITLE));
  if (at.every(marked)) return { is: 'cancelled' };
  return { is: 'confirmed' };
}

/** The same post on its new day. */
export function moveTo(post: ApiPost, date: string, time: string): ApiPost {
  const label = longDate(date, time);
  return {
    ...post, eventDateRaw: date, eventDate: label,
    caption: post.eventDate ? post.caption.replace(post.eventDate, label) : post.caption,
  };
}

export interface CheckReport { confirmed: number; unsure: number; cancelled: string[]; moved: ApiPost[] }

/** Look at the pages behind these events, each page once, until time is up. */
export async function checkEvents(posts: ApiPost[], today: string, end: number, parallel = 12): Promise<CheckReport> {
  const report: CheckReport = { confirmed: 0, unsure: 0, cancelled: [], moved: [] };
  const byPage = new Map<string, ApiPost[]>();
  for (const p of posts) if (p.eventUrl && p.title && p.eventDateRaw) byPage.set(p.eventUrl, [...(byPage.get(p.eventUrl) ?? []), p]);
  const rules = new Map<string, Promise<Robots>>();
  const queue = [...byPage];
  let next = 0;
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (next < queue.length && Date.now() < end) {
      const [address, events] = queue[next++];
      try {
        const u = new URL(address);
        if (!rules.has(u.origin)) rules.set(u.origin, getRobots(u.origin));
        const page = (await rules.get(u.origin)!)(u.pathname + u.search) ? await getPage(address, 7_000) : null;
        for (const p of events) {
          const v: Verdict = page ? judge(page.body, { title: p.title!, date: p.eventDateRaw! }, today) : { is: 'unsure' };
          if (v.is === 'cancelled') report.cancelled.push(p.id);
          else if (v.is === 'moved') report.moved.push(moveTo(p, v.date, v.time));
          else report[v.is]++;
        }
      } catch { report.unsure += events.length; }
    }
  }));
  return report;
}
