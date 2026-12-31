// The real photo of an event or a place, from the page that announces it.
//
// Most towns put the poster on the event's own page and leave it out of the list
// the scout reads. This opens those pages. The hard part is not finding a picture
// but the right one: every page of a site also carries its crest, its header and
// its "submit your event" button. So a picture counts only if it stands in the
// page's own content, is not on the front page too, is not on the page of a
// different event of the same site, and is large enough to be one.

import { parse } from 'node-html-parser';
import sharp from 'sharp';
import { fold } from '@/lib/scout/dates';
import { getImage, getPage, getRobots } from '@/lib/scout/web';
import { decodeEntities } from '@/lib/htmlEntities';
import { isStandInImage } from '@/lib/sources/realImage';
import { isDirectoryUrl, looksLikeLogo } from '@/lib/sources/venuePhoto';

const NOT_A_PHOTO = /logo|wappen|gemeindewapen|icon|sprite|placeholder|platzhalter|dummy|blank|pixel|spacer|avatar|banner-?ad|loading|default|no[-_]?(?:image|photo|picture)|kein[-_]?bild|crest|coat[-_]?of|favicon|captcha|flagge|flags?[/_.-]|button|btn|arrow|pfeil|qr[-_]?code|header|kopfbild|slider|slideshow|einreichen|anfahrt|lageplan|stadtplan|ortsplan|staticmap|maps?[/_.-]|weather|wetter|sponsor|partner|social|share|facebook|instagram|youtube|whatsapp|print|drucken|\.svg|\.gif|^data:/i;
// Addresses that stop working after days, or that show somebody else.
const NOT_FROM = /(?:^|\.)(?:fbcdn\.net|cdninstagram\.com|gravatar\.com|ytimg\.com|openstreetmap\.org|maps\.\w+\.\w+|gem2go\.at|paypalobjects\.com)$/i;
const MIN_W = 400, MIN_H = 260;
const TOO_FLAT = 0.45;
const MOST_CANDIDATES = 4;
const PAGE_MS = 8_000, PICTURE_MS = 6_000;

export interface PagePicture { url: string; stated: boolean }

/** What pictures a page offers as its own, best first. */
export function pagePictures(html: string, base: string, place = false): PagePicture[] {
  let root;
  try { root = parse(html, { comment: false, blockTextElements: { script: false, style: false } }); } catch { return []; }
  const out = new Map<string, PagePicture>();
  const add = (raw: string | undefined | null, stated: boolean) => {
    if (!raw) return;
    let u: URL;
    try { u = new URL(decodeEntities(raw.trim()), base); } catch { return; }
    if (u.protocol === 'http:') u.protocol = 'https:';
    const url = u.toString();
    if (u.protocol !== 'https:' || NOT_FROM.test(u.hostname) || NOT_A_PHOTO.test(u.pathname) || looksLikeLogo(url) || isStandInImage(url)) return;
    if (!out.has(url)) out.set(url, { url, stated });
  };

  for (const m of root.querySelectorAll('meta')) {
    const name = m.getAttribute('property') ?? m.getAttribute('name') ?? '';
    if (/^(?:og:image(?::secure_url|:url)?|twitter:image(?::src)?)$/i.test(name)) add(m.getAttribute('content'), true);
  }
  // A place's own website shows it in the header; a town's shows the town there.
  for (const el of root.querySelectorAll(place ? 'footer, nav' : 'header, footer, nav, aside')) el.remove();
  const main = (place ? root : null) ?? root.querySelector('main') ?? root.querySelector('[role="main"]') ?? root.querySelector('article') ?? root.querySelector('#content') ?? root;
  for (const img of main.querySelectorAll('img').slice(0, 40)) {
    const w = parseInt(img.getAttribute('width') ?? '', 10), h = parseInt(img.getAttribute('height') ?? '', 10);
    if ((w && w < 150) || (h && h < 110) || NOT_A_PHOTO.test(`${img.getAttribute('class') ?? ''} ${img.getAttribute('alt') ?? ''}`)) continue;
    const link = img.closest('a')?.getAttribute('href');
    if (link && /\.(?:jpe?g|png|webp)(?:\?|$)/i.test(link)) add(link, false);
    const widest = (img.getAttribute('data-srcset') ?? img.getAttribute('srcset'))?.split(/,\s+/)
      .map(s => s.trim().split(/\s+/)).sort((a, b) => parseFloat(b[1] ?? '0') - parseFloat(a[1] ?? '0'))[0]?.[0];
    add(widest || img.getAttribute('data-src') || img.getAttribute('data-lazy-src') || img.getAttribute('src'), false);
  }
  return [...out.values()];
}

/**
 * How much of a picture is one flat colour, 0 to 1. A sheet of text, a logo on its
 * background and an empty picture are mostly that; photos and posters are not.
 */
export async function flatness(picture: Buffer): Promise<number> {
  const N = 48;
  const { data } = await sharp(picture).resize(N, N, { fit: 'fill' }).flatten({ background: '#fff' }).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const shades = new Map<number, number>();
  for (let i = 0; i < data.length; i += 3) {
    const shade = ((data[i] + 8) >> 4) * 1024 + ((data[i + 1] + 8) >> 4) * 32 + ((data[i + 2] + 8) >> 4);
    shades.set(shade, (shades.get(shade) ?? 0) + 1);
  }
  return Math.max(...shades.values()) / (N * N);
}

/** Is there a picture at this address that can fill a card? */
export async function isCardPicture(url: string): Promise<boolean> {
  const picture = await getImage(url, PICTURE_MS);
  if (!picture) return false;
  try {
    const { width = 0, height = 0, format, hasAlpha } = await sharp(picture).metadata();
    if (format === 'svg' || format === 'gif') return false;
    if (format === 'png' && hasAlpha && width < 700) return false;   // a logo, cut out
    const shape = width / height;
    return width >= MIN_W && height >= MIN_H && shape > 0.4 && shape < 2.7 && await flatness(picture) < TOO_FLAT;
  } catch { return false; }
}

export interface Pictureless { id: string; title: string; url: string }

/** "Yoga 3" and "Yoga 4" are one thing; so is Friday's market and Saturday's. */
const subject = (title: string) => fold(title).replace(/[^\p{L}]+/gu, ' ').trim();

/**
 * Look for the photos of several things announced on ONE website. Returns id →
 * photo, or null where the page was read and has none; ids it did not get to are
 * left out. One website, so two requests at a time and no more than `limit` pages.
 */
export async function photosOnSite(
  items: Pictureless[], opts: { place?: boolean; limit: number; deadline: number },
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const bySubject = new Map<string, Pictureless[]>();
  for (const it of items) (bySubject.get(subject(it.title)) ?? bySubject.set(subject(it.title), []).get(subject(it.title))!).push(it);
  // One address for different things is a list, and says nothing about any of them.
  const subjectsAt = new Map<string, number>();
  for (const same of bySubject.values()) for (const url of new Set(same.map(i => i.url))) subjectsAt.set(url, (subjectsAt.get(url) ?? 0) + 1);

  const queue: { ids: string[]; url: string }[] = [];
  for (const same of bySubject.values()) {
    const own = same.find(i => subjectsAt.get(i.url) === 1 && !isDirectoryUrl(i.url) && !/\.(?:ics|pdf)(?:\?|$)/i.test(i.url));
    if (own) queue.push({ ids: same.map(i => i.id), url: own.url });
    else for (const i of same) out.set(i.id, null);
  }
  if (queue.length === 0) return out;

  const origin = new URL(queue[0].url).origin;
  const robots = await getRobots(origin);
  const isFront = (url: string) => new URL(url).pathname.replace(/\/(?:index\.\w+)?$/, '') === '' && !new URL(url).search;
  let front = new Set<string>();
  if (queue.some(q => !isFront(q.url)) && robots('/')) {
    const page = await getPage(`${origin}/`, PAGE_MS);
    if (page) front = new Set(pagePictures(page.body, page.url).map(p => p.url));
  }

  const seen: { ids: string[]; pictures: PagePicture[] }[] = [];
  const work = queue.slice(0, opts.limit);
  await Promise.all([0, 1].map(async () => {
    while (work.length > 0 && Date.now() < opts.deadline) {
      const { ids, url } = work.shift()!;
      const u = new URL(url);
      const page = robots(u.pathname + u.search) ? await getPage(url, PAGE_MS) : null;
      const own = page ? pagePictures(page.body, page.url, opts.place) : [];
      seen.push({ ids, pictures: isFront(url) ? own : own.filter(p => !front.has(p.url)) });
    }
  }));

  const uses = new Map<string, number>();
  for (const s of seen) for (const p of s.pictures) uses.set(p.url, (uses.get(p.url) ?? 0) + 1);
  for (const s of seen) {
    let found: string | null = null;
    for (const p of s.pictures.filter(p => uses.get(p.url) === 1).slice(0, MOST_CANDIDATES)) {
      if (await isCardPicture(p.url)) { found = p.url; break; }
    }
    for (const id of s.ids) out.set(id, found);
  }
  return out;
}
