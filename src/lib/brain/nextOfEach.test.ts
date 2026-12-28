import { expect, it } from 'vitest';
import type { ApiPost } from '@/lib/sources/shared';
import { nextOfEach } from './curator';

it('lists a repeating event once, on its next date', () => {
  const p = (id: string, title: string, day: string | undefined, lat = 48) =>
    ({ id, title, caption: title, isEvent: Boolean(day), eventDateRaw: day, location: { name: 'x', lat, lng: 16 } }) as unknown as ApiPost;
  expect(nextOfEach([
    p('a', 'Hallenturnier U12', '2027-01-02'), p('b', 'Hallenturnier U12', '2027-01-03'), p('c', 'Hallenturnier U12', '2027-01-03', 47),
    p('d', 'Café Central', undefined), p('e', 'Café Central', undefined),
  ]).map(x => x.id)).toEqual(['a', 'c', 'd', 'e']);
});
