import { it, expect, vi, afterEach } from 'vitest';

const saved: { at?: string } = {};
vi.mock('@/lib/serverCache', () => ({
  cacheGet: async () => null,
  cacheSet: async (_: string, v: { at: string }) => { saved.at = v.at; },
}));
vi.mock('@/lib/eventsDb', () => ({
  savePhoto: async () => true,
  readBarePlaces: async (after: string) => Array.from({ length: 100 }, (_, i) => ({
    id: `p${String(Number(after.slice(1) || 0) + i + 1).padStart(6, '0')}`, title: 'Place', location: { name: 'X', lat: 1, lng: 1 },
  })),
}));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('ends inside its budget when every lookup is slow, and remembers where it got to', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', () => new Promise(r => setTimeout(() => r(new Response('{}')), 10_000)));
  const { huntPhotos } = await import('./photoHunt');
  const start = Date.now();
  const run = huntPhotos(270_000);
  await vi.advanceTimersByTimeAsync(300_000);
  const report = await run;
  expect(report.looked).toBeGreaterThan(50);
  expect(report.looked).toBeLessThan(100);   // stopped in the middle of a page
  expect(saved.at).toBe(`p${String(report.looked).padStart(6, '0')}`);
  expect(Date.now() - start).toBeLessThanOrEqual(300_000);
});
