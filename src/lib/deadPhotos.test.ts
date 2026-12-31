import { describe, expect, it } from 'vitest';
import { findDead } from './deadPhotos';

const row = (id: string, code: number) => ({ id, image: `https://lh3.googleusercontent.com/p/${id}-${code}=s4800-w1600` });
const status = async (url: string) => {
  const code = Number(/-(\d+)=/.exec(url)![1]);
  if (code === 0) throw new Error('timeout');
  return code;
};
const later = () => Date.now() + 5_000;

describe('findDead', () => {
  it('finds expired links and keeps working or uncertain ones', async () => {
    const dead = await findDead([row('a', 200), row('b', 403), row('c', 200), row('d', 0), row('e', 503), row('f', 404)], later(), status);
    expect([...dead.keys()].sort()).toEqual(['b', 'f']);
  });

  it('takes nothing off when nearly everything is refused', async () => {
    expect((await findDead([row('a', 403), row('b', 403), row('c', 200)], later(), status)).size).toBe(0);
  });

  it('knows that a bare web address is not a picture', async () => {
    expect((await findDead([{ id: 'x', image: 'https://example.at/' }], later(), status)).has('x')).toBe(true);
  });
});
