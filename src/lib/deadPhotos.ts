// Stored picture links that stopped working. Google hands out temporary addresses
// for its place photos; once one expires the post shows an empty cover, yet still
// ranks as a post with a photo and is never searched for a new one.

import { clearPhotos, readDoubtfulPhotos } from '@/lib/eventsDb';
import { isBareAddress } from '@/lib/postPhoto';
import { cacheGet, cacheSet } from '@/lib/serverCache';

const DONE_KEY = 'nova:photos:dead:v1';
const EVERY_S = 24 * 60 * 60;
const PARALLEL = 12;
/** More dead than this means Google is refusing us, not that the pictures are gone. */
const MAX_DEAD_SHARE = 0.5;

type Status = (url: string) => Promise<number>;
const askStatus: Status = async url => {
  // The smallest copy Google makes, so a check costs a few kilobytes.
  const res = await fetch(url.replace(/=[\w-]+$/, '=s64'), { signal: AbortSignal.timeout(8_000) });
  await res.body?.cancel();
  return res.status;
};

/** Which of these pictures are gone for good. A timeout or a busy server proves nothing. */
export async function findDead(rows: { id: string; image: string }[], end: number, status: Status = askStatus): Promise<Map<string, string>> {
  const dead = new Map(rows.filter(r => isBareAddress(r.image)).map(r => [r.id, r.image]));
  const queue = rows.filter(r => !isBareAddress(r.image));
  const gone: typeof rows = [];
  let asked = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (queue.length > 0 && Date.now() < end) {
      const row = queue.shift()!;
      const code = await status(row.image).catch(() => 0);
      if (code === 0) continue;
      asked++;
      if (code === 403 || code === 404 || code === 410) gone.push(row);
    }
  }));
  if (gone.length <= asked * MAX_DEAD_SHARE) for (const r of gone) dead.set(r.id, r.image);
  return dead;
}

/** Once a day. Returns null when it is not due. */
export async function clearDeadPhotos(end: number): Promise<{ checked: number; dead: number; cleared: number } | null> {
  if (await cacheGet(DONE_KEY)) return null;
  const rows = await readDoubtfulPhotos();
  const dead = await findDead(rows, end);
  const cleared = await clearPhotos(dead);
  await cacheSet(DONE_KEY, { at: Date.now() }, EVERY_S);
  return { checked: rows.length, dead: dead.size, cleared };
}
