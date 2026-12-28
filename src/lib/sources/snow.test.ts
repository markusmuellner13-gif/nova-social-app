import { describe, it, expect } from 'vitest';
import { pickSnowPlaces, snowTier } from './snow';
import { isSnowSeason } from '@/lib/season';
import type { OverpassElement } from './osm';

let id = 1;
const el = (tags: Record<string, string>): OverpassElement => ({ type: 'way', id: id++, tags });

describe('pickSnowPlaces', () => {
  it('leads with the ski area, not its numbered slopes', () => {
    const names = pickSnowPlaces([
      ...Array.from({ length: 50 }, (_, i) => el({ name: String(i), 'piste:type': 'downhill' })),
      el({ name: 'Familienabfahrt Family (1)', 'piste:type': 'downhill' }),
      el({ name: 'Raxseilbahn', aerialway: 'cable_car' }),
      el({ name: 'Semmering Hirschenkogel', landuse: 'winter_sports', website: 'x' }),
    ]).map(e => e.tags?.name);
    expect(names[0]).toBe('Semmering Hirschenkogel');
    expect(names).toContain('Familienabfahrt Family');
    expect(names).toHaveLength(3);
  });
  it('shows a trail mapped in many pieces once', () => {
    expect(pickSnowPlaces([el({ name: 'Weinweg', 'piste:type': 'nordic' }), el({ name: 'Weinweg', 'piste:type': 'nordic' })])).toHaveLength(1);
  });
  it('caps a huge resort and mixes what follows the areas', () => {
    const many = pickSnowPlaces([
      ...Array.from({ length: 200 }, (_, i) => el({ name: `Lift ${'abcdefghij'[i % 10]}x${i}y`, aerialway: 'chair_lift' })),
      el({ name: 'Eislaufplatz', leisure: 'ice_rink' }),
    ]);
    expect(many).toHaveLength(9);
    expect(many[0].tags?.name).toBe('Eislaufplatz');
  });
  it('leaves out planned slopes and ordinary shops', () => {
    expect(snowTier({ 'piste:type': 'proposed' })).toBeNull();
    expect(snowTier({ shop: 'clothes', sport: 'snowboard' })).toBeNull();
  });
});

describe('isSnowSeason', () => {
  const dec = new Date(2026, 11, 28), jul = new Date(2026, 6, 15);
  it('knows both hemispheres and the tropics', () => {
    expect(isSnowSeason(47.6, dec)).toBe(true);
    expect(isSnowSeason(47.6, jul)).toBe(false);
    expect(isSnowSeason(-45, jul)).toBe(true);
    expect(isSnowSeason(-45, dec)).toBe(false);
    expect(isSnowSeason(1.35, dec)).toBe(false);
  });
});
