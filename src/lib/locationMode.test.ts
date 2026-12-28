import { it, expect } from 'vitest';
import { manualPickState, MANUAL_TTL_MS } from './locationMode';

it('treats a hand-picked city as a visit that lapses', () => {
  const now = 1_800_000_000_000;
  expect(manualPickState(null, now)).toBe('none');
  expect(manualPickState(String(now - 60_000), now)).toBe('active');
  expect(manualPickState(String(now - MANUAL_TTL_MS - 1), now)).toBe('lapsed');
  expect(manualPickState('1', now)).toBe('lapsed');   // what older versions stored
});
