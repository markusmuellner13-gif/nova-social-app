import { beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';

const pages: Record<string, string> = {};
const pictures: Record<string, Buffer> = {};
const opened: string[] = [];
vi.mock('@/lib/scout/web', () => ({
  getRobots: async () => (path: string) => !path.startsWith('/private'),
  getPage: async (url: string) => { opened.push(url); return pages[url] ? { url, type: 'text/html', body: pages[url] } : null; },
  getImage: async (url: string) => pictures[url] ?? null,
}));
import { flatness, isCardPicture, pagePictures, photosOnSite } from './pagePhoto';
import { groupBySite } from './pageHunt';

const S = 'https://town.example';
const noise = (w: number, h: number) => {
  const raw = Buffer.from(Array.from({ length: w * h * 3 }, (_, i) => Math.floor(i / 3) % w * 255 / w * (i % 3 === 0 ? 1 : 0.5) + Math.floor(i / 3 / w) * 100 / h));
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg().toBuffer();
};
const blank = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#fff' } }).png().toBuffer();
const page = (img: string, head = '') => `<html><head>${head}</head><body><header><img src="/town.jpg"></header><main><h1>X</h1>${img}</main><footer><img src="/foot.jpg"></footer></body></html>`;

beforeEach(() => { for (const o of [pages, pictures]) for (const k of Object.keys(o)) delete o[k]; opened.length = 0; });

describe('pictures a page offers', () => {
  it('takes the content, not the header, footer, crest or buttons', () => {
    const html = page('<img src="/wappen.png"><img src="/a.jpg" width="40"><a href="/gross/poster.jpg"><img src="/klein/poster.jpg"></a>');
    expect(pagePictures(html, `${S}/e/1`).map(p => p.url)).toEqual([`${S}/gross/poster.jpg`, `${S}/klein/poster.jpg`]);
  });
  it('a stated picture leads, and http becomes https', () => {
    const html = page('<img src="/b.jpg">', '<meta property="og:image" content="http://town.example/og.jpg?a=1&amp;b=2">');
    expect(pagePictures(html, `${S}/e/1`)[0]).toEqual({ url: `${S}/og.jpg?a=1&b=2`, stated: true });
  });
  it('a place shows itself in its header', () => expect(pagePictures(page(''), S, true).map(p => p.url)).toEqual([`${S}/town.jpg`]));
});

describe('is it a photo', () => {
  it('right size, and not one flat colour', async () => {
    pictures[`${S}/ok.jpg`] = await noise(800, 600);
    pictures[`${S}/small.jpg`] = await noise(200, 150);
    pictures[`${S}/blank.png`] = await blank(800, 600);
    expect(await Promise.all(['ok.jpg', 'small.jpg', 'blank.png', 'gone.jpg'].map(f => isCardPicture(`${S}/${f}`)))).toEqual([true, false, false, false]);
    expect(await flatness(pictures[`${S}/blank.png`])).toBe(1);
  });
});

describe('one website', () => {
  const item = (id: string, title: string, url = `${S}/e/${id}`) => ({ id, title, url });
  const go = (items: ReturnType<typeof item>[]) => photosOnSite(items, { limit: 50, deadline: Date.now() + 10_000 });

  it('keeps an own poster; drops what stands on the front page or on another event', async () => {
    const big = await noise(800, 600);
    for (const f of ['own', 'front', 'shared']) pictures[`${S}/${f}.jpg`] = big;
    pages[`${S}/`] = page('<img src="/front.jpg">');
    pages[`${S}/e/1`] = page('<img src="/front.jpg"><img src="/shared.jpg"><img src="/own.jpg">');
    pages[`${S}/e/2`] = page('<img src="/shared.jpg">');
    expect(Object.fromEntries(await go([item('1', 'Konzert'), item('2', 'Flohmarkt')]))).toEqual({ 1: `${S}/own.jpg`, 2: null });
  });
  it('opens one page for a series, and none for a list', async () => {
    pictures[`${S}/y.jpg`] = await noise(800, 600);
    pages[`${S}/e/1`] = page('<img src="/y.jpg">');
    const got = await go([item('1', 'Yoga 1'), item('2', 'Yoga 2'), item('3', 'Fest', `${S}/kalender`), item('4', 'Ball', `${S}/kalender`)]);
    expect(Object.fromEntries(got)).toEqual({ 1: `${S}/y.jpg`, 2: `${S}/y.jpg`, 3: null, 4: null });
    expect(opened).not.toContain(`${S}/kalender`);
  });
  it('respects robots.txt, and leaves out what it had no time for', async () => {
    await go([item('1', 'Fest', `${S}/private/1`)]);
    expect(opened).not.toContain(`${S}/private/1`);
    expect((await photosOnSite([item('1', 'Fest')], { limit: 5, deadline: 0 })).size).toBe(0);
  });
});

it('goes website by website, those near users first', () => {
  const row = (id: string, url: string, lat: number) => ({ id, title: id, url, lat, lng: 16 });
  const sites = groupBySite([row('nova_1', 'https://far.example/1', 10), row('nova_2', 'https://near.example/1', 48), row('nova_3', 'https://far.example/2', 10), row('osm_1', 'cafe.example', 10), row('nova_4', 'not a url', 1)], [{ lat: 48.01, lng: 16 }], () => 0.5);
  expect(sites[0].rows.map(r => r.id)).toEqual(['nova_2']);
  expect(sites).toHaveLength(3);
  expect(sites.find(s => s.place)?.rows[0].url).toBe('https://cafe.example');
});
