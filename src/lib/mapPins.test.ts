import { describe, it, expect } from 'vitest';
import {
  decodePins, inBox, isOver, isPinTile, lngLatToTile, mergePins, pinDate, pinToPost, rowToTuple,
  thinPins, tileBox, tileKey, tilesForView, type MapPin, type PinRow,
} from './mapPins';
import { globeStyle, spreadStacked } from './mapTheme';

const row = (id: string, lat: number, lng: number, category = 'events', date: string | null = '2026-12-30'): PinRow =>
  ({ id, category, lat, lng, title: ` ${id}\n name `, event_date_raw: date });
const pin = (id: string, lat: number, lng: number, weight = 1): MapPin =>
  ({ id, category: 'events', lat, lng, title: id, date: '', weight });

describe('pin encoding', () => {
  it('round-trips a row', () => {
    const [p] = decodePins([rowToTuple(row('a', 48.123456, 16.3))]);
    expect(p).toEqual({ id: 'a', category: 'events', lat: 48.12346, lng: 16.3, title: 'a name', date: '2026-12-30', weight: 1 });
  });
  it('drops rows without a real position', () => {
    expect(rowToTuple(row('a', 0, 0))).toBeNull();
    expect(rowToTuple({ ...row('a', 1, 1), lat: null })).toBeNull();
    expect(decodePins(null)).toEqual([]);
    expect(decodePins([['x'], 5])).toEqual([]);
  });
});

describe('isOver', () => {
  it('drops an event only once its evening is over everywhere', () => {
    const now = Date.parse('2026-12-28T09:00:00Z');
    expect(isOver('2026-12-27', now)).toBe(false);
    expect(isOver('2026-12-27', now + 2 * 3600_000)).toBe(true);
    expect(isOver('2026-12-28', now + 2 * 3600_000)).toBe(false);
    expect(isOver(null, now)).toBe(false);
    expect(isOver('TBC', now)).toBe(false);
  });
});

describe('thinPins', () => {
  it('keeps the total and mixes categories', () => {
    const rows = [
      ...Array.from({ length: 100 }, (_, i) => row(`m${i}`, 48.2, 16.37, 'music')),
      row('market', 48.21, 16.38, 'community'),
      row('lonely', -33.8, 151.2),
    ];
    const out = thinPins(rows, 0.3, 8);
    expect(out).toHaveLength(9);
    expect(out.reduce((n, p) => n + p[6], 0)).toBe(102);
    expect(out.map(p => p[0])).toEqual(expect.arrayContaining(['market', 'lonely']));
  });
});

describe('tiles', () => {
  it('finds the tile a point is in, everywhere', () => {
    for (const [lat, lng] of [[48.2, 16.37], [-41.13, -71.31], [64.1, -21.9], [-36.8, 174.7]]) {
      for (const z of [8, 11]) expect(inBox(tileBox(lngLatToTile(lng, lat, z)), lat, lng)).toBe(true);
    }
  });
  it('loads nothing far out, regions at 7, towns at 11', () => {
    const v = { west: 16.2, east: 16.5, south: 48.1, north: 48.3 };
    expect(tilesForView(v, 5)).toEqual([]);
    expect(tilesForView(v, 8).every(t => t.z === 8)).toBe(true);
    const town = tilesForView(v, 11.5);
    expect(town.every(t => t.z === 11)).toBe(true);
    expect(town.length).toBeLessThanOrEqual(9);
    expect(town.map(tileKey)).toContain(tileKey(lngLatToTile(16.35, 48.2, 11)));
  });
  it('works across the date line', () => {
    const t = tilesForView({ west: 179.5, east: -179.5, south: -17, north: -16 }, 8);
    expect(t.length).toBeGreaterThan(0);
    expect(t.length).toBeLessThanOrEqual(6);
    expect(t.every(x => isPinTile(x.z, x.x, x.y))).toBe(true);
  });
  it('refuses tiles the API does not serve', () => {
    expect(isPinTile(8, 3, 4)).toBe(true);
    expect(isPinTile(9, 3, 4)).toBe(false);
    expect(isPinTile(8, 256, 4)).toBe(false);
    expect(isPinTile(8, 1.5, 4)).toBe(false);
    expect(isPinTile(NaN, NaN, NaN)).toBe(false);
  });
});

describe('mergePins', () => {
  it('replaces the weighted world pins inside a loaded tile, keeps the rest', () => {
    const tile = lngLatToTile(16.37, 48.2, 8);
    const world = [pin('a', 48.2, 16.37, 50), pin('syd', -33.8, 151.2, 7)];
    const tiles = new Map([[tileKey(tile), { tile, pins: [pin('a', 48.2, 16.37), pin('b', 48.21, 16.37)] }]]);
    const out = mergePins(world, tiles);
    expect(out.map(p => [p.id, p.weight])).toEqual([['a', 1], ['b', 1], ['syd', 7]]);
  });
});

describe('pinToPost', () => {
  it('makes something a map card and the router can use', () => {
    const p = pinToPost({ ...pin('x', 1, 2), date: '2026-12-31' });
    expect(p.location).toMatchObject({ lat: 1, lng: 2 });
    expect(p.isEvent).toBe(true);
    expect(p.eventDate).toBe('31 Dec 2026');
    expect(pinDate('soon')).toBe('soon');
  });
});

describe('spreadStacked', () => {
  it('gives a crowd on one point room, without leaving the neighbourhood', () => {
    const out = spreadStacked(Array.from({ length: 400 }, () => ({ lat: 48.2, lng: 16.37 })));
    const xy = out.map(([lng, lat]) => [(lng - 16.37) * 111_320 * Math.cos(48.2 * Math.PI / 180), (lat - 48.2) * 111_320]);
    let nearest = Infinity;
    for (let i = 0; i < 60; i++) for (let j = 0; j < i; j++) nearest = Math.min(nearest, Math.hypot(xy[i][0] - xy[j][0], xy[i][1] - xy[j][1]));
    expect(nearest).toBeGreaterThan(15);
    expect(Math.max(...xy.map(([x, y]) => Math.hypot(x, y)))).toBeLessThan(460);
  });
});

describe('globeStyle', () => {
  it('recolours the ground and leaves the original untouched', () => {
    const style = { version: 8, layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#000' } },
      { id: 'landcover_wood', type: 'fill', paint: { 'fill-color': '#111', 'fill-pattern': 'wood-pattern' } },
      { id: 'place_city', type: 'symbol', paint: { 'text-color': '#222' } },
    ] };
    const out = globeStyle(style);
    expect(out.layers[0].paint!['background-color']).not.toBe('#000');
    expect(out.layers[1].paint).not.toHaveProperty('fill-pattern');
    expect(out.layers[2].paint!['text-color']).toBe('#f1f5f9');
    expect(style.layers[0].paint['background-color']).toBe('#000');
  });
});
