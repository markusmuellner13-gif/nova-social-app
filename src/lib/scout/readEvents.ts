// Reading events off an ordinary web page.
//
// Ticket platforms publish machine-readable listings; a village's own website
// almost never does. What it has is a list: the same little block repeated, each
// with a date and a title. This finds those blocks by looking for dates first
// and then asking, for each one, "what is the smallest box around you that also
// contains a title?" — which works on any site design without knowing it.

import { parse, HTMLElement, NodeType, type Node } from 'node-html-parser';
import { findDates, fold, isRangeJoin, type FoundDate } from './dates';
import { isNotAnEvent, isOnlyDayWords } from './topic';
import { topicOfLabel } from './words';
import { decodeEntities } from '@/lib/htmlEntities';
import type { CrawledEvent } from '@/lib/sources/webCrawler';

const MAX_HTML = 1_500_000;
const MAX_EVENTS = 80;
const MAX_CARD_TEXT = 1_600;

const EVENTISH = /event|veranst|termin|kalend|calend|agenda|manifest|spettac|aktiv|activ|akce|wydarz|program|happen/i;
const TITLEISH = /title|titel|titre|titolo|titulo|headline|header|name|summary|bezeichnung|subject|betreff/i;
const PLACEISH = /location|venue|place|\bort\b|veranstaltungsort|lieu|luogo|lugar|local\b|standort|adresse|address/i;
const DATEISH = /date|datum|\btag\b|zeit|time|\bday|month|monat/i;
// A date after one of these is about paperwork, not about when to turn up.
const PAPERWORK = /(?:veroffentlicht|erstellt|aktualisiert|geandert|aushang|angeschlagen|abgenommen|kundgemacht|stand|gultig|frist|anmeldeschluss|anmeldung bis|bewerbung|published|posted|updated|modified|deadline|register by|registration|apply by|expires|pubblicat|scadenza|publie|mis a jour|publicad|actualizad|gepubliceerd|opublikowan|zverejneno|vydano|bis zum|bis spatestens|spatestens)[^\n]{0,18}$/;

const isElement = (n: Node | null | undefined): n is HTMLElement => Boolean(n && n.nodeType === NodeType.ELEMENT_NODE);
const clean = (s: string) => decodeEntities(s).replace(/[\s\u00ad\u200b]+/g, ' ').trim();
const marks = (el: HTMLElement) => `${el.getAttribute('class') ?? ''} ${el.id ?? ''} ${el.getAttribute('itemprop') ?? ''}`;

const LABELISH = /kateg|categ|rubrik|genre|badge|event-?type|tipo|\btags?\b|\blabel/i;

/** What the site itself files the entry under, "Konzert" or "Divadlo", if it says so. */
function labelOf(card: HTMLElement, title: string): string | undefined {
  const labels = card.querySelectorAll('*').filter(e => LABELISH.test(marks(e))).slice(0, 6).map(e => clean(e.text)).filter(t => t.length > 2 && t.length <= 40 && t !== title);
  return labels.find(t => topicOfLabel(t));
}

interface DateHit { el: HTMLElement; found: FoundDate; endDate?: string }

/** A heading's own words, without the category label some sites tuck inside it. */
function headingText(el: HTMLElement): string {
  const label = el.childNodes.filter(isElement).find(k => /kateg|categ|badge|label|subtitle|rubrik|\btags?\b|small|untertitel/i.test(marks(k)) || k.tagName === 'SMALL');
  const all = textOf(el);
  if (!label) return all;
  const own = clean(el.childNodes.filter(n => n !== label).map(n => (isElement(n) ? textOf(n) : n.rawText ?? '')).join(' '));
  return own.length >= 4 ? own : all;
}

function textOf(el: HTMLElement): string { return clean(el.structuredText ?? el.text ?? ''); }

/** Every element that itself carries a date, in its text or its attributes. */
function dateHits(root: HTMLElement, today: string, country?: string): DateHit[] {
  const hits: DateHit[] = [];
  const opts = { today, country };
  const walk = (el: HTMLElement, depth: number) => {
    if (depth > 60 || hits.length > 600) return;
    for (const attr of ['datetime', 'data-date', 'data-start', 'data-start-date', 'data-event-date', 'content']) {
      const v = el.getAttribute(attr);
      if (!v || v.length > 40) continue;
      if (attr === 'content' && !/startDate/i.test(el.getAttribute('itemprop') ?? '')) continue;
      if (/publish|pub-?date|updated|entry-date|post-date/i.test(marks(el))) continue;
      const found = findDates(v, opts)[0];
      if (found) { hits.push({ el, found }); return; }
    }
    // Split date boxes: <div class="date"><span>14</span><span>Jan</span></div>
    // only make a date when read together, so try the joined text of small ones.
    const kids = el.childNodes.filter(isElement);
    if (kids.length === 0 || kids.length <= 6) {
      const own = textOf(el);
      if (own.length >= 5 && own.length <= 90) {
        const all = findDates(own, opts);
        // One date (or one range) in a short piece of text: this is the date.
        const range = all.length === 2 && isRangeJoin(own.slice(all[0].end, all[1].index));
        if (all.length === 1 || range) {
          if (!PAPERWORK.test(fold(own.slice(0, all[0].index)))) hits.push({ el, found: all[0], endDate: range ? all[1].date : all[0].until });
          return;
        }
      }
    }
    for (const n of el.childNodes) {
      if (isElement(n)) { walk(n, depth + 1); continue; }
      const t = clean(n.rawText ?? '');
      if (t.length < 5 || t.length > 1200) continue;
      const all = findDates(t, opts);
      if (all.length === 0 || all.length > 4) continue;
      if (PAPERWORK.test(fold(t.slice(0, all[0].index)))) continue;
      hits.push({ el, found: all[0], endDate: all[1] && isRangeJoin(t.slice(all[0].end, all[1].index)) ? all[1].date : all[0].until });
    }
  };
  walk(root, 0);
  return hits;
}

const GENERIC_LINK = /^(?:mehr|more|details?|info|weiter(?:lesen)?|read more|learn more|lire la suite|en savoir plus|leggi|leer mas|mehr erfahren|zur? .{0,20}|hier|here|ical|ics|export|google ?maps?|karte|map|tickets?|anmelden|zuruck|back|\W*)$/;

/** Strip the date and time out of a line and see whether a title is left. */
function titleFrom(raw: string, today: string, country?: string): string {
  let t = clean(raw);
  for (const d of findDates(t, { today, country }).reverse()) t = `${t.slice(0, d.index)} ${t.slice(d.end)}`;
  t = t.replace(/\b\d{1,2}[:.]\d\d\s*(?:Uhr|h|hrs|am|pm|AM|PM)?\b/g, ' ').replace(/\b\d{1,2}\s*Uhr\b/g, ' ').replace(/\s\d{1,2}\.\s*$/g, ' ')
    .replace(/(?:^|\s)(?:Mo|Di|Mi|Do|Fr|Sa|So|Mon|Tue|Wed|Thu|Fri|Sat|Sun|Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag|lun|mar|mer|jeu|ven|sam|dim|gio|sab|dom)[.,]*(?=\s|$)/gi, ' ')
    .replace(/\(\s*[,.\-–]*\s*\)/g, ' ')
    .replace(/^[\s\-–—|:,.•·/]+|[\s\-–—|:,•·/]+$/g, '').replace(/\s+/g, ' ').trim();
  return t;
}

function goodTitle(t: string): boolean {
  if (t.length < 4 || t.length > 160) return false;
  // What is left when a sentence about a date loses its date.
  if (/^(?:um|ab|von|bis|am|at|from|until|dalle|alle|dès|à|a partir)\s/.test(t)) return false;
  if (!/\p{L}{3,}/u.test(t) && !/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]{2,}/.test(t)) return false;
  return !isOnlyDayWords(t) && !GENERIC_LINK.test(fold(t));
}

function titleIn(card: HTMLElement, hit: DateHit, today: string, country?: string): string {
  const tries: HTMLElement[] = [
    ...card.querySelectorAll('h1,h2,h3,h4,h5,h6'),
    ...card.querySelectorAll('*').filter(e => TITLEISH.test(marks(e)) && !DATEISH.test(e.getAttribute('class') ?? '')).slice(0, 8),
    ...card.querySelectorAll('a'),
    ...card.querySelectorAll('strong,b,td,dt,p').slice(0, 8),
  ];
  for (const e of tries) {
    if (e === hit.el && e.tagName !== 'A' && !/^H\d$/.test(e.tagName ?? '')) continue;
    const t = titleFrom(headingText(e), today, country);
    if (goodTitle(t)) return t;
  }
  return '';
}

/** Is this box a list of several entries rather than one? */
function holdsSeveral(card: HTMLElement, hits: DateHit[], mine: DateHit): boolean {
  let others = 0;
  for (const h of hits) {
    if (h === mine || h.el === mine.el) continue;
    if (h.found.date === mine.found.date || h.found.date === mine.endDate) continue;
    let p: HTMLElement | null = h.el;
    for (let i = 0; p && i < 14; i++) { if (p === card) { others++; break; } p = p.parentNode as HTMLElement | null; }
    if (others) return true;
  }
  return false;
}

function link(card: HTMLElement, base: string, title: string): string {
  const own = card.tagName === 'A' ? card : null;
  const links = [...(own ? [own] : []), ...card.querySelectorAll('a')].filter(a => {
    const h = a.getAttribute('href') ?? '';
    return h && !/^(?:#|javascript:|mailto:|tel:)/i.test(h) && !/\.(?:ics|jpe?g|png|webp)(?:$|\?)|maps\.google|google\.[a-z]+\/maps/i.test(h);
  });
  const best = links.find(a => fold(textOf(a)).includes(fold(title).slice(0, 18))) ?? links[0];
  if (!best) return base;
  try { const u = new URL(decodeEntities(best.getAttribute('href')!), base); return /^https?:$/.test(u.protocol) ? u.toString() : base; } catch { return base; }
}

const NOT_A_PHOTO = /logo|wappen|icon|sprite|placeholder|platzhalter|dummy|blank|pixel|spacer|avatar|banner-?ad|loading|default|no-?image|crest|coat|favicon|\.svg|\.gif|^data:/i;

function picture(card: HTMLElement, base: string): string | undefined {
  for (const img of card.querySelectorAll('img').slice(0, 4)) {
    const srcset = img.getAttribute('data-srcset') ?? img.getAttribute('srcset');
    const widest = srcset?.split(',').map(s => s.trim().split(/\s+/)).sort((a, b) => parseInt(b[1] ?? '0') - parseInt(a[1] ?? '0'))[0]?.[0];
    const src = widest || img.getAttribute('data-src') || img.getAttribute('data-lazy-src') || img.getAttribute('src');
    if (!src || NOT_A_PHOTO.test(src)) continue;
    const w = parseInt(img.getAttribute('width') ?? '0');
    if (w && w < 90) continue;
    try { const u = new URL(decodeEntities(src), base); if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString(); } catch { /* next */ }
  }
  const style = card.querySelector('[style*="background-image"]')?.getAttribute('style');
  const m = style && /url\((['"]?)([^'")]+)\1\)/.exec(decodeEntities(style));
  if (m && !NOT_A_PHOTO.test(m[2])) { try { return new URL(m[2], base).toString(); } catch { /* none */ } }
  return undefined;
}

/** Does the box, a box around it, or its link speak of events? */
function saysEvent(card: HTMLElement, base: string): boolean {
  let el: HTMLElement | null = card;
  for (let up = 0; el && up < 5; up++) {
    if (EVENTISH.test(marks(el))) return true;
    el = el.parentNode as HTMLElement | null;
    if (!isElement(el) || el.tagName === 'BODY') break;
  }
  return card.querySelectorAll('a[href]').slice(0, 4).some(a => {
    try { return EVENTISH.test(new URL(a.getAttribute('href')!, base).pathname); } catch { return false; }
  });
}

/** A time picked up from elsewhere in the box counts only if it is a plausible start. */
const daytime = (t?: string) => (t && t >= '05:00' && t < '24:00' ? t : undefined);

/** A weekly class is one thing to do, not fifty: keep its next few dates. */
const MAX_DATES_PER_TITLE = 4;

export interface ReadOptions {
  url: string;
  today: string;
  country?: string;
  /** On a home page, only boxes that call themselves events count. */
  strict?: boolean;
  /** Told about every title that is thrown out, so the scout can learn from it. */
  onReject?: (title: string) => void;
}

/** Every upcoming event listed on the page, soonest first. */
export function readEventBlocks(html: string, { url, today, country, strict, onReject }: ReadOptions): CrawledEvent[] {
  // Slips of paper, not pages: a document viewer's list is the notice board.
  if (html.length > MAX_HTML) html = html.slice(0, MAX_HTML);
  let root: HTMLElement;
  try { root = parse(html, { comment: false, blockTextElements: { script: false, noscript: false, style: false } }); } catch { return []; }
  for (const junk of root.querySelectorAll('script,style,noscript,template,nav,footer,svg,select,form[role="search"]')) junk.remove();

  const hits = dateHits(root, today, country);
  const cards: { card: HTMLElement; hit: DateHit; title: string; key: string }[] = [];
  const used = new Set<HTMLElement>();
  for (const hit of hits) {
    // Climb from the date until the box around it also holds a title. Stop
    // before the box grows into the whole list.
    let box: HTMLElement | null = hit.el;
    for (let up = 0; box && up < 8; up++) {
      if (box.tagName === 'BODY' || box.tagName === 'HTML') break;
      if (textOf(box).length > MAX_CARD_TEXT || holdsSeveral(box, hits, hit)) break;
      const title = titleIn(box, hit, today, country);
      if (title) {
        // Keep climbing while the parent is still only about this one entry: the
        // picture, link and place usually sit one box further out.
        let card = box;
        for (let more = 0; more < 4; more++) {
          const p = card.parentNode as HTMLElement | null;
          if (!isElement(p) || !p.tagName || /^(?:BODY|HTML|MAIN|TBODY|TABLE|UL|OL)$/.test(p.tagName)) break;
          if (textOf(p).length > MAX_CARD_TEXT || holdsSeveral(p, hits, hit)) break;
          card = p;
        }
        if (!used.has(card)) {
          used.add(card);
          const better = titleIn(card, hit, today, country) || title;
          cards.push({ card, hit, title: better, key: `${box.tagName}.${(box.getAttribute('class') ?? '').split(/\s+/)[0]}` });
        }
        break;
      }
      const parent = box.parentNode as HTMLElement | null;
      box = isElement(parent) ? parent : null;
    }
  }

  // A list repeats its box. One lone date in running text is not a calendar —
  // unless the box itself says that it is one.
  const repeats = new Map<string, number>();
  for (const c of cards) repeats.set(c.key, (repeats.get(c.key) ?? 0) + 1);
  const pageIsCalendar = EVENTISH.test(url.replace(/^https?:\/\/[^/]+/, ''));

  const out: CrawledEvent[] = [];
  const seen = new Set<string>();
  const dates = new Map<string, number>();
  cards.sort((a, b) => (a.hit.found.date < b.hit.found.date ? -1 : 1));
  for (const { card, hit, title, key } of cards) {
    if (hit.found.date < today) continue;
    if (strict && !saysEvent(card, url)) continue;
    if ((repeats.get(key) ?? 0) < 2 && !EVENTISH.test(marks(card)) && !pageIsCalendar) continue;
    if (isNotAnEvent(title)) { onReject?.(title); continue; }
    if (/useFlipbook|amtstafel|kundmachung|muell|abfall/i.test(link(card, url, title))) continue;
    const name = fold(title).replace(/[^\p{L}\p{N}]/gu, '');
    const id = `${name}|${hit.found.date}`;
    if (seen.has(id) || (dates.get(name) ?? 0) >= MAX_DATES_PER_TITLE) continue;
    seen.add(id);
    dates.set(name, (dates.get(name) ?? 0) + 1);

    const whole = textOf(card);
    const place = card.querySelectorAll('*').find(e => PLACEISH.test(marks(e)) && !DATEISH.test(e.getAttribute('class') ?? ''));
    const venue = place ? clean(place.text).replace(/^(?:veranstaltungsort|ort|location|venue|where|wo|lieu|luogo|lugar)\s*:?\s*/i, '').slice(0, 90) : '';
    const time = hit.found.time ?? daytime(/(?:^|[^\d.])(\d{1,2})[:.](\d\d)\s*(?:Uhr|h\b|–|-|bis|$)/i.exec(whole.replace(/\d{1,2}\.\d{1,2}\.\d{2,4}/g, ' '))?.slice(1, 3).map(x => x.padStart(2, '0')).join(':'));
    const words = card.querySelectorAll('p,[class*="desc"],[class*="teaser"],[class*="text"]').map(e => clean(e.text))
      .filter(t => t.length > 40 && !fold(t).startsWith(fold(title).slice(0, 30))).sort((a, b) => b.length - a.length)[0];
    out.push({
      name: title,
      description: (words ?? '').slice(0, 320),
      startDate: time && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) ? `${hit.found.date}T${time}` : hit.found.date,
      endDate: hit.endDate && hit.endDate > hit.found.date ? hit.endDate : undefined,
      url: link(card, url, title),
      image: picture(card, url),
      kind: labelOf(card, title),
      venue: venue.length > 2 && !findDates(venue, { today, country }).length && goodTitle(venue) ? venue : undefined,
    });
    if (out.length >= MAX_EVENTS) break;
  }
  return out.sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
}

// ── Calendar files ───────────────────────────────────────────────────────────

const unescapeIcs = (s: string) => clean(s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').replace(/<[^>]+>/g, ' '));

export function readIcs(ics: string, today: string): CrawledEvent[] {
  const lines = ics.slice(0, MAX_HTML).replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out: CrawledEvent[] = [];
  let cur: Record<string, string> | null = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') {
      const m = cur && /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d))?/.exec(cur.DTSTART ?? '');
      const name = unescapeIcs(cur?.SUMMARY ?? '');
      if (cur && m && goodTitle(name) && !isNotAnEvent(name)) {
        const date = `${m[1]}-${m[2]}-${m[3]}`;
        // A time ending in Z is UTC; without the town's zone it would be wrong
        // by hours, so only the day is kept.
        const time = m[4] && !cur.DTSTART.endsWith('Z') ? `T${m[4]}:${m[5]}` : '';
        if (date >= today) out.push({
          name: name.slice(0, 160), description: unescapeIcs(cur.DESCRIPTION ?? '').slice(0, 320), startDate: date + time,
          url: /^https?:\/\//.test(cur.URL ?? '') ? cur.URL : '', venue: unescapeIcs(cur.LOCATION ?? '').slice(0, 90) || undefined, kind: unescapeIcs(cur.CATEGORIES ?? '').slice(0, 40) || undefined,
        });
      }
      cur = null;
      continue;
    }
    const at = line.indexOf(':');
    if (cur && at > 0) cur[line.slice(0, at).split(';')[0].toUpperCase()] = line.slice(at + 1);
  }
  return out.sort((a, b) => (a.startDate < b.startDate ? -1 : 1)).slice(0, MAX_EVENTS);
}
