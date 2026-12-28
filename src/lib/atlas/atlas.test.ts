import { describe, expect, it } from 'vitest';
import { atlasSeed, placeToPost } from './run';
import { isPhotoFile, photosOfTown, type PlaceFacts } from './wikidata';
import { validateEventPost } from '@/lib/eventValidation';
import { packPost, unpackPost } from '@/lib/postStorage';
import { hasCoreContent } from '@/lib/postQuality';
import { enforceRealImages } from '@/lib/sources/realImage';
import { namesThePlace } from '@/lib/photoHunt';

const facts: PlaceFacts = {
  qid: 'Q1', title: 'Blue Castle', localTitle: 'Blaues Schloss', about: 'castle in Austria', town: 'Testdorf', country: 'Austria',
  website: 'https://castle.example/', since: 1420, lat: 48.1, lng: 16.2, image: 'Blue Castle 01.jpg', gone: false,
};

describe('a place becomes a card', () => {
  const post = placeToPost(facts, 'sightseeing')!;
  it('that passes every gate a feed post passes', () => {
    expect(validateEventPost(post).ok).toBe(true);
    expect(hasCoreContent(post)).toBe(true);
    expect(enforceRealImages([post])[0].image).toBe('https://commons.wikimedia.org/wiki/Special:FilePath/Blue_Castle_01.jpg?width=1280');
    expect(post).toMatchObject({ id: 'wd_Q1', isEvent: false, location: { name: 'Blue Castle, Testdorf' } });
  });
  it('unless it is gone, or has no photo, place or name', () => {
    for (const bad of [{ gone: true }, { image: undefined }, { image: 'Map of x.jpg' }, { lat: undefined }, { title: 'Q123' }]) {
      expect(placeToPost({ ...facts, ...bad }, 'sightseeing')).toBeNull();
    }
  });
  it('and survives compact storage unchanged', () => {
    expect(unpackPost(JSON.parse(JSON.stringify(packPost(post))))).toEqual(post);
    expect(JSON.stringify(packPost(post)).length).toBeLessThan(JSON.stringify(post).length);
  });
  it('and old, complete rows still read', () => expect(unpackPost(post)).toEqual(post));
});

it('ships at least 100,000 places in known categories', () => {
  const { categories, places } = atlasSeed();
  expect(places.length).toBeGreaterThan(100_000);
  expect(new Set(places.map(p => p[0])).size).toBe(places.length);
  expect(places.every(([, c]) => categories[c])).toBe(true);
});

describe('which files are photos of what', () => {
  it('no crests, maps, engravings', () => {
    for (const f of ['Wappen Baden.jpg', 'Droužkovice CZ CoA.jpg', 'Baden map.jpg', 'Baden 1899.jpg', 'Baden.svg']) expect(isPhotoFile(f), f).toBe(false);
    expect(isPhotoFile('Baden Kurpark 2019.jpg')).toBe(true);
  });
  it('a town photo names the town', () => {
    expect(photosOfTown(['Řepov, dům III.jpg', 'Kurpark.jpg', 'Badenweiler.jpg'], 'Řepov')).toEqual(['Řepov, dům III.jpg']);
    expect(photosOfTown(['Badenweiler.jpg'], 'Baden')).toEqual([]);
  });
  it('a place photo names the place, not just its street', () => {
    expect(namesThePlace('Gasthaus Goldener Hirsch Wien 02.jpg', 'Gasthaus Goldener Hirsch', 'Wien')).toBe(true);
    expect(namesThePlace('Stephansplatz Wien.jpg', 'Restaurant Wien', 'Wien')).toBe(false);
    expect(namesThePlace('Leo Park.jpg', 'Leo', 'Wien')).toBe(false);
  });
});

it('lets events in one town share its photo, but not strangers', () => {
  const image = 'https://commons.wikimedia.org/wiki/Special:FilePath/T.jpg';
  const p = (id: string, imageOf?: string) => ({ ...placeToPost(facts, 'events')!, id, image, imageOf, title: id, caption: id, organizer: id, eventUrl: `https://x.example/${id}`, location: { name: id, lat: 1, lng: 1 } });
  expect(enforceRealImages([p('aaaaaaa', 'T-town'), p('bbbbbbb', 'T-town'), p('ccccccc')]).map(x => Boolean(x.image))).toEqual([true, true, false]);
});
