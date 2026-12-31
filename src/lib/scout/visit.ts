// One visit to one town's website: find where its events are, and read them.

import { parse } from 'node-html-parser';
import { decodeEntities } from '@/lib/htmlEntities';
import { extractEventsFromHtml, type CrawledEvent } from '@/lib/sources/webCrawler';
import { linkFeatures, type OnlineModel } from './model';
import { readEventBlocks, readIcs } from './readEvents';
import { isNotAnEvent } from './topic';
import { fold } from './dates';
import { getPage, getRobots, type Page, type Robots } from './web';

export interface VisitInput {
  website: string;
  country: string;
  today: string;
  /** Where the events were last time. */
  known?: string;
  /** Also open the home page of a site it knows, to learn which link leads there. */
  study?: boolean;
}

export interface VisitResult {
  reachable: boolean;
  events: CrawledEvent[];
  /** The page they were on. */
  source?: string;
  pages: number;
  /** The home page's links, when one of them turned out to lead to the events. */
  choice?: LinkChoice;
  /** Titles it threw out as not being events. */
  rejected: string[];
  /** How many events came from published, machine-readable data. */
  published: number;
}

/** What a home page offered: the link that led to the events, and the likeliest others. */
export interface LinkChoice { right: number[]; others: number[][] }

const OTHERS = 40;
const PAGES_PER_VISIT = 5;
const ENOUGH = 3;
const MIN_SCORE = 0.25;
// The best links are opened even when the model doubts them all: a scout that
// never checks its doubts can never find out that they were wrong.
const ALWAYS_TRY = 2;
const HOPELESS = 0.04;
// Portals some town addresses now lead to: their events are not the town's.
const PORTAL = /(?:^|\.)(?:gem2go\.info|facebook\.com|instagram\.com|google\.[a-z.]+|wikipedia\.org|tiscover\.at)$/i;
const NOT_A_PAGE = /\.(?:pdf|docx?|xlsx?|zip|jpe?g|png|gif|webp|mp[34]|avi|rss|xml|json)(?:$|\?)/i;
// Month-by-month views and single entries go on for ever.
const ENDLESS = /[?&](?:date|month|monat|jahr|year|day|tribe-bar-date|start|page|p|offset)=|\/(?:19|20)\d\d[-/]\d\d/i;

const site = (host: string) => {
  const parts = host.replace(/^www\./, '').split('.');
  // gemeinde.gv.at, town.gov.uk, city.lg.jp: the town's name is one label further in.
  const deep = parts.length > 2 && parts[parts.length - 2].length <= 3;
  return parts.slice(deep ? -3 : -2).join('.');
};

/** The same page under its other addresses: with www, with http, with a slash. */
const pageKey = (url: string) => url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/#.*$/, '').replace(/\/(?:index\.(?:php|html?))?$/i, '');

/** The address again with www added or dropped, over https: old lists go stale. */
export function otherAddress(website: string): string | null {
  try {
    const u = new URL(website);
    u.protocol = 'https:';
    u.hostname = u.hostname.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`;
    return u.toString();
  } catch { return null; }
}

interface Link { url: string; f: number[]; score: number; /** The home page link this one was reached through. */ via?: Link }

function linksOn(page: Page, model: OnlineModel, seen: Set<string>): Link[] {
  let root;
  try { root = parse(page.body, { comment: false, blockTextElements: { script: false, style: false } }); } catch { return []; }
  const home = site(new URL(page.url).hostname);
  const best = new Map<string, Link>();
  for (const a of root.querySelectorAll('a[href]').slice(0, 900)) {
    const href = decodeEntities(a.getAttribute('href') ?? '').trim();
    if (!href || /^(?:#|javascript:|mailto:|tel:|data:)/i.test(href) || NOT_A_PAGE.test(href)) continue;
    let u: URL;
    try { u = new URL(href, page.url); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || site(u.hostname) !== home) continue;
    u.hash = '';
    const url = u.toString();
    if (seen.has(pageKey(url)) || ENDLESS.test(url) || url.length > 300) continue;
    const text = decodeEntities(`${a.text} ${a.getAttribute('title') ?? ''}`).replace(/\s+/g, ' ').trim().slice(0, 120);
    const f = linkFeatures(url, text);
    const score = f.length ? model.score(f) : 0;
    const have = best.get(url);
    if (!have || have.score < score) best.set(url, { url, f, score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

/** Everything a page says about upcoming events, by whichever reader works. */
export function readAnyEvents(
  page: Page, today: string, country: string,
  opts: { strict?: boolean; onReject?: (title: string) => void; onPublished?: (n: number) => void } = {},
): CrawledEvent[] {
  if (/text\/calendar/i.test(page.type) || page.body.startsWith('BEGIN:VCALENDAR')) return readIcs(page.body, today);
  const dated = (e: CrawledEvent) => /^\d{4}-\d\d-\d\d/.test(e.startDate) && e.startDate.slice(0, 10) >= today && !isNotAnEvent(e.name);
  const published = extractEventsFromHtml(page.body).filter(dated)
    .map(e => ({ ...e, startDate: e.startDate.replace(/T00:00.*$/, ''), url: absolute(e.url, page.url), image: e.image ? absolute(e.image, page.url) : undefined }));
  const read = published.length >= ENOUGH ? [] : readEventBlocks(page.body, { url: page.url, today, country, strict: opts.strict, onReject: opts.onReject });
  opts.onPublished?.(published.length);
  const have = new Set(published.map(e => `${fold(e.name)}|${e.startDate.slice(0, 10)}`));
  return [...published, ...read.filter(e => !have.has(`${fold(e.name)}|${e.startDate.slice(0, 10)}`))].slice(0, 60);
}

function absolute(u: string, base: string): string {
  try { return new URL(u || base, base).toString(); } catch { return base; }
}

const calendarFile = (html: string, base: string): string | null => {
  const m = /<a[^>]+href=["']([^"']+(?:\.ics|[?&]ical=1|outlook-ical=1)[^"']*)["']/i.exec(html);
  // One entry's "add to my calendar" link is not the calendar.
  if (!m || /event\/|eventid|uid=/i.test(m[1])) return null;
  try { return new URL(decodeEntities(m[1]).replace(/^webcal:/i, 'https:'), base).toString(); } catch { return null; }
};

export async function visitSite(input: VisitInput, model: OnlineModel): Promise<VisitResult> {
  const { country, today } = input;
  const result: VisitResult = { reachable: false, events: [], pages: 0, rejected: [], published: 0 };
  const seen = new Set<string>();
  let robots: Robots = () => true;

  const open = async (url: string): Promise<Page | null> => {
    if (result.pages >= PAGES_PER_VISIT || seen.has(pageKey(url))) return null;
    seen.add(pageKey(url));
    const u = new URL(url);
    if (!robots(u.pathname + u.search)) return null;
    result.pages++;
    const page = await getPage(url);
    if (!page || PORTAL.test(new URL(page.url).hostname)) return null;
    result.reachable = true;
    seen.add(pageKey(page.url));
    return page;
  };
  const read = (page: Page, strict = false) => readAnyEvents(page, today, country, {
    strict, onReject: t => { if (result.rejected.length < 40) result.rejected.push(t); }, onPublished: n => { result.published += n; },
  });
  const keep = (events: CrawledEvent[], source: string) => {
    if (events.length > result.events.length) { result.events = events; result.source = source; }
  };

  let start: URL;
  try { start = new URL(input.website); } catch { return result; }
  robots = await getRobots(start.origin);

  const learnFrom = (links: Link[], right: Link | undefined, alsoGood: Set<string>) => {
    const others = links.filter(l => l !== right && l.f.length > 0 && !alsoGood.has(pageKey(l.url))).slice(0, OTHERS).map(l => l.f);
    if (right?.f.length && others.length) result.choice = { right: right.f, others };
  };

  // Been here before: straight to the page that had the events.
  if (input.known) {
    const page = await open(input.known);
    if (page) keep(read(page), input.known);
    if (result.events.length > 0) {
      const front = input.study && result.events.length >= 2 ? await open(input.website) : null;
      if (front) {
        const links = linksOn(front, model, new Set([pageKey(front.url)]));
        const right = pageKey(input.known);
        learnFrom(links, links.find(l => pageKey(l.url) === right), new Set());
      }
      return result;
    }
  }

  let home = await open(input.website);
  const other = !home && !result.reachable && robots('/') ? otherAddress(input.website) : null;
  if (other) {
    // Its rules are asked for again: this is a different host.
    robots = await getRobots(new URL(other).origin);
    seen.delete(pageKey(other));
    home = await open(other);
  }
  if (!home) return result;

  // The home page's own teaser list is a last resort, so it is read but does
  // not end the search.
  const teaser = read(home, true);
  const offered = linksOn(home, model, seen);
  const good = new Set<string>();
  let best: Link | undefined;
  let queue = [...offered];
  let tried = 0;
  while (queue.length && result.events.length < ENOUGH && result.pages < PAGES_PER_VISIT) {
    const link = queue.shift()!;
    if (link.score < (tried < ALWAYS_TRY ? HOPELESS : MIN_SCORE)) break;
    tried++;
    const page = await open(link.url);
    if (!page) continue;
    const events = read(page);
    if (events.length >= 2) good.add(pageKey((link.via ?? link).url));
    if (events.length >= 2 && events.length > result.events.length) best = link.via ?? link;
    keep(events, link.url);
    if (events.length < ENOUGH) {
      const ics = calendarFile(page.body, page.url);
      const file = ics ? await open(ics) : null;
      if (file) keep(read(file), ics!);
      // "Leisure" often leads to "Events": look one level further in.
      const deeper = linksOn(page, model, seen).filter(l => l.score > 0.5).slice(0, 6);
      const listed = new Set(queue.map(l => l.url));
      queue = [...queue, ...deeper.filter(l => !listed.has(l.url)).map(l => ({ ...l, via: link.via ?? link }))].sort((a, b) => b.score - a.score);
    }
  }
  // The lesson: of all the links here, this is the one that led to events.
  learnFrom(offered, best, good);
  if (teaser.length > result.events.length) keep(teaser, input.website);
  return result;
}
