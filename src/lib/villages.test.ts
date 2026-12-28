import { describe, it, expect } from 'vitest';
import { VILLAGES, villageCategories, villagesInSeason } from './villages';

const JAN = new Date('2027-01-15T12:00:00Z');
const JUL = new Date('2027-07-15T12:00:00Z');
const find = (n: string) => VILLAGES.find(v => v.city === n)!;

describe('villages', () => {
  it('has valid, unique entries', () => {
    expect(new Set(VILLAGES.map(v => `${v.city}|${v.country}`)).size).toBe(VILLAGES.length);
    for (const v of VILLAGES) {
      expect(v.city && v.country).toBeTruthy();
      expect(Math.abs(v.lat)).toBeLessThan(75);
      expect(Math.abs(v.lng)).toBeLessThanOrEqual(180);
      expect(Number.isFinite(v.lat + v.lng)).toBe(true);
    }
  });
  it('covers Semmering, in the right spot', () => {
    expect(find('Semmering').lat).toBeCloseTo(47.63, 1);
    expect(find('Semmering').lng).toBeCloseTo(15.83, 1);
  });
  it('fetches snow only while there is a season, on either hemisphere', () => {
    expect(villageCategories(find('Semmering'), JAN)).toContain('snow');
    expect(villageCategories(find('Semmering'), JUL)).not.toContain('snow');
    expect(villageCategories(find('Queenstown'), JUL)).toContain('snow');
    expect(villageCategories(find('Hallstatt'), JAN)).not.toContain('snow');
  });
  it('puts resorts in season first and loses nobody', () => {
    expect(villagesInSeason(JAN)[0].ski).toBe(true);
    expect(villagesInSeason(JAN)).toHaveLength(VILLAGES.length);
    expect(villagesInSeason(JUL)[0].lat).toBeLessThan(0);
  });
});
