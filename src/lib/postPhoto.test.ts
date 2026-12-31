import { describe, expect, it } from 'vitest';
import { commonsPage, isFromAbove, photoOf, photosFirst } from './postPhoto';

const commons = (f: string) => `https://commons.wikimedia.org/wiki/Special:FilePath/${f}?width=1280`;

describe('what a post shows', () => {
  it('does not take a web address for a picture', () => {
    expect(photoOf({ image: 'https://example.at/' })).toBe('');
    expect(photoOf({ image: 'https://example.at/a.jpg' })).toBe('https://example.at/a.jpg');
  });

  it('its own photo or nothing', () => {
    expect(photoOf({ image: 'https://a.example/1.jpg' })).toBe('https://a.example/1.jpg');
    expect(photoOf({ image: '' })).toBe('');
    expect(photoOf({})).toBe('');
  });
  it('never a photo of the town, also from an old cache', () => expect(photoOf({ image: commons('T.jpg'), imageOf: 'T' })).toBe(''));
  it('never a view from a plane or a satellite', () => {
    for (const f of ['Flugaufnahme-Niederhelfenschwil.jpg', 'Aerial_view_of_X.jpg', 'Vue_a%C3%A9rienne_de_Y.jpg', 'Lake_Z_Landsat_8.jpg', 'Satellite_image_of_Crete.jpg', 'ISS045-E-1234.jpg', 'Leteck%C3%BD_pohled.jpg']) expect(isFromAbove(commons(f)), f).toBe(true);
    for (const f of ['Schloss_Baden.jpg', 'Mississippi.jpg', 'Swissotel.jpg', 'Trondheim.jpg']) expect(isFromAbove(commons(f)), f).toBe(false);
  });
  it('photos first, otherwise as they came', () => {
    const p = (id: string, image = '') => ({ id, image });
    expect(photosFirst([p('a'), p('b', 'https://x/1.jpg'), p('c'), p('d', 'https://x/2.jpg')]).map(x => x.id)).toEqual(['b', 'd', 'a', 'c']);
  });
});

it('credits Commons photos and nothing else', () => {
  expect(commonsPage('https://commons.wikimedia.org/wiki/Special:FilePath/A_b.jpg?width=1280')).toBe('https://commons.wikimedia.org/wiki/File:A_b.jpg');
  expect(commonsPage('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/A_b.jpg/900px-A_b.jpg')).toBe('https://commons.wikimedia.org/wiki/File:A_b.jpg');
  expect(commonsPage('https://upload.wikimedia.org/wikipedia/en/a/ab/A_b.jpg')).toBeNull();
  expect(commonsPage('')).toBeNull();
});
