import { describe, expect, it } from 'vitest';
import { aerialOf, commonsPage, photoOf } from './postPhoto';
import { postImageSrcSet, postImageUrl } from './imageUrl';

const vienna = { lat: 48.2082, lng: 16.3738 };

describe('what a post shows', () => {
  it('its own photo first', () => expect(photoOf({ id: 'osm_1', category: 'venues', location: vienna, image: 'https://a.example/1.jpg' })).toBe('https://a.example/1.jpg'));
  it('the real place from above when it has none', () => {
    const src = photoOf({ id: 'osm_1', category: 'venues', location: vienna, image: '' });
    expect(src).toBe('/api/aerial?lat=48.20820&lng=16.37380&z=18');
    expect(postImageUrl(src, 480)).toBe(src);
    expect(postImageSrcSet(src)).toBe('');
  });
  it('a ski area from further away', () => expect(aerialOf({ id: 'osm_1', category: 'snow', location: { lat: 47.2, lng: 11.4 } })).toContain('z=15'));
  it('nothing for an event pinned on its town, or outside the covered countries', () => {
    expect(aerialOf({ id: 'eb_1', category: 'music', isEvent: true, location: vienna })).toBe('');
    expect(aerialOf({ id: 'tm_1', category: 'music', isEvent: true, location: vienna })).not.toBe('');
    expect(aerialOf({ id: 'osm_1', category: 'venues', location: { lat: 6.5, lng: 3.4 } })).toBe('');
    expect(aerialOf({ id: 'osm_1', category: 'venues' })).toBe('');
  });
});

it('credits Commons photos and nothing else', () => {
  expect(commonsPage('https://commons.wikimedia.org/wiki/Special:FilePath/A_b.jpg?width=1280')).toBe('https://commons.wikimedia.org/wiki/File:A_b.jpg');
  expect(commonsPage('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/A_b.jpg/900px-A_b.jpg')).toBe('https://commons.wikimedia.org/wiki/File:A_b.jpg');
  expect(commonsPage('https://upload.wikimedia.org/wikipedia/en/a/ab/A_b.jpg')).toBeNull();
  expect(commonsPage('')).toBeNull();
});
