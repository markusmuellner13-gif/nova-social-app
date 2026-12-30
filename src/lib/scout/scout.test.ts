import { describe, expect, it } from 'vitest';
import { findDates } from './dates';
import { features, linkFeatures, OnlineModel, seedLinkModel } from './model';
import { isCancelled, isNotAnEvent, isOnlyDayWords, seedSense, TopicModel } from './topic';
import { readEventBlocks, readIcs } from './readEvents';
import { parseRobots } from './web';
import { METHOD, remember, shardOf, SHARDS, writeDiary } from './memory';
import { judge, moveTo } from './check';
import { gotWorse, isExamQuestion, mayReject, wronglyRejected } from './exam';
import { otherAddress } from './visit';
import { confidence, daysAhead, dropRoutine, dropSharedPictures, fitting, guessRate, priority } from './run';
import { scoutTowns } from './towns';

const today = '2026-12-28';

describe('dates', () => {
  const first = (s: string, country?: string) => findDates(s, { today, country })[0]?.date;
  it.each([
    ['Samstag, 16. Jänner 2027', undefined, '2027-01-16'],
    ['16.01.2027', undefined, '2027-01-16'],
    ['3 février 2027', undefined, '2027-02-03'],
    ['14 de marzo de 2027', undefined, '2027-03-14'],
    ['March 5, 2027', 'United States', '2027-03-05'],
    ['02/03/2027', 'United States', '2027-02-03'],
    ['02/03/2027', 'United Kingdom', '2027-03-02'],
    ['2027-01-09', undefined, '2027-01-09'],
  ])('%s', (text, country, want) => expect(first(text, country)).toBe(want));
  it('refuses days that do not exist', () => expect(first('31.02.2027')).toBeUndefined());
});

describe('reading a page', () => {
  const page = `<html><body><main><ul>
    <li><h3><a href="/v/1">Neujahrskonzert der Stadtkapelle</a></h3><span>02.01.2027, 19:00 Uhr</span></li>
    <li><h3><a href="/v/2">Bauernmarkt am Hauptplatz</a></h3><span>09.01.2027</span></li>
    <li><h3><a href="/v/3">Restmüll Abfuhr</a></h3><span>11.01.2027</span></li>
    <li><h3><a href="/v/4">Faschingsumzug</a></h3><span>07.02.2026</span></li>
  </ul></main></body></html>`;
  const events = readEventBlocks(page, { url: 'https://town.example/termine', today, country: 'Austria' });
  it('finds the events with date and link', () => {
    expect(events.map(e => [e.name, e.startDate.slice(0, 10)])).toEqual([
      ['Neujahrskonzert der Stadtkapelle', '2027-01-02'], ['Bauernmarkt am Hauptplatz', '2027-01-09'],
    ]);
    expect(events[0].url).toBe('https://town.example/v/1');
  });
  it('survives rubbish', () => expect(readEventBlocks('<<<li>>', { url: 'https://x.example/', today })).toEqual([]));
  it('reads calendar files', () => {
    const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Summer fair\r\nDTSTART;VALUE=DATE:20270710\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Old fair\r\nDTSTART;VALUE=DATE:20200710\r\nEND:VEVENT\r\nEND:VCALENDAR';
    expect(readIcs(ics, today).map(e => [e.name, e.startDate.slice(0, 10)])).toEqual([['Summer fair', '2027-07-10']]);
  });
});

describe('what is not an event', () => {
  it.each(['Restmüll', 'Gemeinderatssitzung', 'Alle anzeigen', 'Wybierz kategorię', '[email protected]', 'Vast inloopspreekuur', 'Brielle - Thoelaverweg 1, Jumbo', 'Special Events', 'Papier', 'Sklo', 'avvisi', 'Gennaio 2027', 'november január', 'Dança', 'Saúde e bem-estar', "Mayor's Court", 'Veranstaltungskalender', 'Prerušenie distribúcie elektriny',
    '3 eventos 3', '0 wydarzenia, 1', 'Просмотров: 3981', '23 декабря — День Дальней авиации ВВС России', '6 genmercoledì', 'El municipio', 'vietor', 'Kulturní dům OBSAZENO', 'HORARIO BIBLIOTECA MUNICIPAL',
    'Maakuntahallituksen kokous', '2026. -i képviselő-testületi ülés', 'Nessun Evento in Programma', 'Good Friday (Holiday)', 'Closed to the Public - Year-end', 'ŠTRVTOK / CSÜTÖRTÖK', 'Altöl-Annahme', 'Kliknij, aby przejść wydarzeń z dnia Sty 7',
    'OGŁOSZENIE o zamiarze', 'Drobečková navigace', 'Eventos', 'Dzisiaj', '52 247 чел', 'Séance du conseil 19h Février', 'Møte Formannskapet', 'Mattino - Molto nuvoloso', 'BMO Branch Manager'])('%s', t => expect(isNotAnEvent(t)).toBe(true));
  it.each(['Christmas market', 'Jazz im Schlosspark', 'Fête de la musique', 'Tennis court opening party', 'Biathlon World Cup 2027 - Einzel Frauen', 'Dança Contemporânea', 'Mayfest', 'Tombola letteraria', 'Parkrun Pruszków', 'Maibaumaufstellen',
    '3 Tenors in Concert', 'Hasičský ples', '11.1. Bingo', '1. Abendveranstaltung des LCC', 'Kolmen kopla tanssit', 'Wochenmarkt Sulzburg', '5 минут до Нового года — концерт'])('%s is one', t => expect(isNotAnEvent(t)).toBe(false));
  it('an old year in the title gives an old article away', () => {
    expect(isNotAnEvent('Stavanie mája 2023', '2027-04-30')).toBe(true);
    expect(isNotAnEvent('Silvester 2026', '2027-01-01')).toBe(false);
    expect(isNotAnEvent('Obecné dni 2027', '2027-06-22')).toBe(false);
  });
  it('one bare word on many days is routine', () => {
    const e = (name: string) => ({ name, startDate: '2027-01-01', url: '' }) as never;
    expect(dropRoutine([e('Glas'), e('Glas'), e('Stadtfest'), e('Yoga im Park'), e('Yoga im Park')]).map(x => x.name)).toEqual(['Stadtfest', 'Yoga im Park', 'Yoga im Park']);
  });
  it('a weekday is no title', () => expect(isOnlyDayWords('Samstag')).toBe(true));
});

describe('learning', () => {
  it('knows a calendar link before its first lesson', () => {
    const m = seedLinkModel();
    expect(m.score(linkFeatures('/veranstaltungen', 'Veranstaltungen'))).toBeGreaterThan(m.score(linkFeatures('/impressum', 'Impressum')));
  });
  it('learns a word it never saw, and keeps it when stored', () => {
    const m = seedLinkModel();
    const f = linkFeatures('/zxqv', 'Zxqv'), before = m.score(f);
    for (let i = 0; i < 40; i++) m.train(f, true);
    expect(m.score(f)).toBeGreaterThan(before + 0.2);
    expect(OnlineModel.from(m.toJSON())!.score(f)).toBeCloseTo(m.score(f), 2);
  });
  it('keeps believing in event links although most links lead nowhere', () => {
    // The ratio seen on real town sites: about one opened link in eight has events.
    const plain = seedLinkModel(), m = seedLinkModel();
    const pages = ['Kultur', 'Vereine', 'Tourismus', 'Events', 'Freizeit', 'Leben', 'Aktuelles', 'Gemeinde'];
    for (let i = 0; i < 4000; i++) {
      const w = pages[i % 8], f = linkFeatures(`/${w}`, w), hit = w === 'Events' && i % 16 < 8;
      plain.train(f, hit); m.trainBalanced(f, hit);
    }
    const s = (x: OnlineModel, w: string) => x.score(linkFeatures(`/${w}`, w));
    expect(s(m, 'Events')).toBeGreaterThan(0.7);
    expect(s(m, 'Events')).toBeGreaterThan(s(plain, 'Events'));
    expect(s(m, 'Vereine')).toBeLessThan(0.1);
    expect(OnlineModel.from(m.toJSON())!.share).toBeCloseTo(m.share, 5);
  });
  it('starts out confident about event links', () => expect(confidence(seedLinkModel())).toBeGreaterThan(0.7));
  it('rejects a damaged stored model', () => expect(OnlineModel.from({ w: 'AAAA', b: 0, n: 1 })).toBeNull());
  it('classifies and learns topics', () => {
    const t = new TopicModel();
    expect(t.classify('Rock concert with live band')).toBe('music');
    for (let i = 0; i < 60; i++) { t.train('Blorptag Stadtpark', 'sports'); t.train('Lesung im Rathaus', 'art'); }
    expect(t.classify('Blorptag')).toBe('sports');
  });
  it('gives no features to an empty title', () => expect(features('')).toEqual([]));
});

describe('checking stored events', () => {
  const ask = (html: string, title = 'Neujahrskonzert der Kapelle') => judge(html, { title, date: '2027-01-02' }, today).is;
  const ld = (...dates: string[]) => dates.map(d => `<script type="application/ld+json">{"@type":"Event","name":"Neujahrskonzert der Kapelle","startDate":"${d}","location":{"name":"Saal"}}</script>`).join('') + '<h1>Neujahrskonzert der Kapelle</h1>';
  it('confirms what is still there', () => expect(ask('<h1>Neujahrskonzert der Kapelle</h1><p>2.1.2027</p>')).toBe('confirmed'));
  it('believes "cancelled" only right at the title', () => {
    expect(ask('<h1>ABGESAGT: Neujahrskonzert der Kapelle</h1>')).toBe('cancelled');
    expect(ask('<h1>Neujahrskonzert der Kapelle</h1><p>Der Vorverkauf laeuft gut. Bei Schlechtwetter wird abgesagt</p>')).toBe('confirmed');
    expect(ask('<li>Neujahrskonzert der Kapelle</li><li>Abgesagt: Ball</li><p>Karten für das Neujahrskonzert der Kapelle gibt es im Rathaus und beim Verein</p>')).toBe('confirmed');
  });
  it('never drops an event because its page is gone or different', () => {
    expect(ask('<h1>404</h1>')).toBe('unsure');
    expect(ask(ld('2027-01-09', '2027-01-16'))).toBe('unsure');
  });
  it('follows one new date in published data', () => {
    expect(judge(ld('2027-01-09T19:30'), { title: 'Neujahrskonzert der Kapelle', date: '2027-01-02' }, today)).toEqual({ is: 'moved', date: '2027-01-09', time: '19:30' });
    expect(ask(ld('2027-01-02'))).toBe('confirmed');
    // Only its next session is published, the one we hold is further down the page.
    expect(ask(`${ld('2027-01-09')}<p>Weitere Termine: 02.01.2027</p>`)).toBe('confirmed');
    expect(judge(ld('2027-01-09').replaceAll('Neujahrskonzert der Kapelle', 'Pilates Kurs'), { title: 'Pilates Kurs', date: '2027-01-16' }, today).is).toBe('unsure');
    const p = moveTo({ caption: 'x\n📅 Saturday, 2 January 2027', eventDate: 'Saturday, 2 January 2027', eventDateRaw: '2027-01-02' } as never, '2027-01-09', '19:30');
    expect([p.eventDateRaw, p.caption]).toEqual(['2027-01-09', 'x\n📅 Saturday, 9 January 2027 · 19:30']);
  });
  it('knows the word in many languages', () => {
    for (const t of ['Konzert ABGESAGT', 'CANCELLED - Fun Run', 'Zrušeno: ples', 'Concert annulé', 'ANNULLATO Mercatino', 'Koncert odwołany', 'Inställt: julmarknad']) expect(isCancelled(t), t).toBe(true);
    for (const t of ['Neujahrskonzert', 'Jazz Night', 'Annual Fair', 'Festa annuale']) expect(isCancelled(t), t).toBe(false);
  });
});

describe('exam', () => {
  const real = Array.from({ length: 100 }, (_, i) => `Konzert Nummer${i} Kirchplatz`);
  it('may not reject until it has proved itself', () => {
    expect(mayReject(wronglyRejected(seedSense(), real.slice(0, 10)))).toBe(false);
    expect(mayReject(wronglyRejected(seedSense(), real))).toBe(true);
  });
  it('loses the right to reject once it throws out real events', () => {
    const bad = seedSense();
    for (let i = 0; i < 4000; i++) bad.train(features(real[i % 100]), false);
    expect(wronglyRejected(bad, real)).toBeGreaterThan(0.9);
    expect(mayReject(wronglyRejected(bad, real))).toBe(false);
  });
  it('keeps about a fifth back, always the same ones', () => {
    const n = real.filter(isExamQuestion).length;
    expect(n).toBeGreaterThan(5); expect(n).toBeLessThan(40);
    expect(isExamQuestion('Jazz Night')).toBe(isExamQuestion(' jazz night '));
  });
  it('notices a lesson that made it worse', () => expect([gotWorse(0.8, 0.7), gotWorse(0.8, 0.79), gotWorse(null, 0.1)]).toEqual([true, false, false]));
});

describe('manners', () => {
  it('obeys robots.txt, longest rule first', () => {
    const ok = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/events\n');
    expect([ok('/'), ok('/private/x'), ok('/private/events')]).toEqual([true, false, true]);
  });
  it('prefers the rules written for it', () => {
    const ok = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: NovaBot\nDisallow: /admin');
    expect([ok('/events'), ok('/admin')]).toEqual([true, false]);
  });
});

describe('memory', () => {
  it('returns soon to a good site and later and later to an empty one', () => {
    const good = remember(undefined, { source: 'https://t.example/e', events: 8, reachable: true }, 1000);
    expect(good).toMatchObject({ u: 'https://t.example/e', y: 8, next: 1072 });
    const once = remember(good, { events: 0, reachable: true }, 2000);
    expect(once.u).toBe(good.u);
    const twice = remember(once, { events: 0, reachable: true }, 3000);
    expect(twice.u).toBeUndefined();
    expect(twice.next - 3000).toBeGreaterThan(once.next - 2000);
  });
  it('gives a town it dismissed the old way another chance, but not one it knows is good', () => {
    const town = { city: 'A', country: 'Austria', lat: 48, lng: 16, website: 'https://a.example', people: 5000 };
    expect(priority(town, { next: 9999, y: 0 }, 0.5, false, 100, 0.5)).toBeGreaterThan(0);
    expect(priority(town, { next: 9999, y: 0, m: METHOD }, 0.5, false, 100, 0.5)).toBe(-1);
    expect(priority(town, { next: 9999, y: 4 }, 0.5, false, 100, 0.5)).toBe(-1);
    expect(remember({ next: 0, y: 0, f: 4 }, { events: 0, reachable: true }, 0)).toMatchObject({ f: 1, m: METHOD });
  });
  it('fills a nearly full table with what comes first, and always refreshes', () => {
    expect([daysAhead(30_000), daysAhead(3_000), daysAhead(0)]).toEqual([200, 45, 21]);
    const rows = ['a', 'b', 'c', 'd'].map(id => ({ id }));
    expect(fitting(rows, new Set(['c']), 1).map(r => r.id)).toEqual(['a', 'c']);
    expect(fitting(rows, new Set(['c']), -5).map(r => r.id)).toEqual(['c']);
  });
  it('keeps one diary line per day', () => {
    const run = { visits: 10, productive: 2, written: 5, lessons: 9 };
    const two = writeDiary(writeDiary([], '2026-12-30', run), '2026-12-30', run);
    expect(two).toEqual([{ day: '2026-12-30', visits: 20, productive: 4, written: 10, lessons: 18 }]);
    expect(writeDiary(two, '2026-12-31', run)).toHaveLength(2);
  });
  it('tries a dead address with and without www', () => {
    expect(otherAddress('http://www.town.example/x')).toBe('https://town.example/x');
    expect(otherAddress('http://town.example')).toBe('https://www.town.example/');
    expect(otherAddress('nonsense')).toBeNull();
  });
  it('puts every site in a group', () => expect(shardOf('https://a.example')).toBeLessThan(SHARDS));
  const town = { city: 'A', country: 'Austria', lat: 48, lng: 16, website: 'https://a.example', people: 5000 };
  it('goes to proven sites first and skips what is not due', () => {
    const proven = priority(town, { next: 0, y: 10 }, 0.5, false, 100, 0.5);
    expect(proven).toBeGreaterThan(priority(town, undefined, 0.5, false, 100, 1));
    expect(priority(town, { next: 200, y: 10 }, 0.5, false, 100, 0.5)).toBe(-1);
    expect(priority(town, undefined, 0.5, true, 100, 0)).toBeGreaterThan(proven);
  });
  it('is unsure about a country it hardly knows', () => {
    expect(guessRate([2, 1], 1) - guessRate([2, 1], 0)).toBeGreaterThan(guessRate([500, 250], 1) - guessRate([500, 250], 0));
  });
  it('drops a picture that sits on different events', () => {
    const e = (name: string, image: string) => ({ name, image, startDate: '2027-01-01', url: '' }) as never;
    expect(dropSharedPictures([e('A', 'crest'), e('B', 'crest'), e('C', 'c')]).map(x => x.image)).toEqual([undefined, undefined, 'c']);
  });
});

it('ships a usable list of towns', () => {
  const towns = scoutTowns();
  expect(towns.length).toBeGreaterThan(70_000);
  expect(towns.filter(t => !/^https?:/.test(t.website) || !Number.isFinite(t.lat) || !t.city).length).toBe(0);
});
