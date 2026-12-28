import { isAdultOnly } from './adultOnly';
import type { Category, Post } from '@/types';

// ─────────────────────────────────────────────────────────────────────────────
// Pins for the maps — shared by /api/map (which builds them) and the two map
// components (which draw them). Pure, so all of it is unit-tested.
//
// Two levels of detail:
//   • the whole world, thinned out: every place that has events is represented,
//     but a city with 900 of them sends a handful, each carrying a `weight` so
//     the bubble on the globe still says 900;
//   • map tiles, once you zoom in: everything we have for the area on screen.
//
// A pin is deliberately tiny. The full post (photo, description, links) is
// fetched when one is tapped — sending it for every pin was 600 KB for 450 pins.
// ─────────────────────────────────────────────────────────────────────────────

/** [id, category, lat, lng, title, date (YYYY-MM-DD or ''), weight] */
export type PinTuple = [string, string, number, number, string, string, number];

export interface MapPin {
  id: string;
  category: Category;
  lat: number;
  lng: number;
  title: string;
  /** ISO day, or '' for places and undated things to do. */
  date: string;
  /** How many events this pin stands for. */
  weight: number;
}

export interface PinRow {
  id: string;
  category: string;
  lat: number | null;
  lng: number | null;
  title: string | null;
  event_date_raw: string | null;
}

const TITLE_MAX = 70;
const round5 = (n: number) => Math.round(n * 1e5) / 1e5;

export function rowToTuple(r: PinRow, weight = 1): PinTuple | null {
  if (r.lat == null || r.lng == null || !Number.isFinite(r.lat) || !Number.isFinite(r.lng)) return null;
  // 0,0 is what a source sends when it has no location, not a place.
  if (r.lat === 0 && r.lng === 0) return null;
  if (isAdultOnly(r.title)) return null;
  return [
    r.id, r.category, round5(r.lat), round5(r.lng),
    (r.title ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX),
    r.event_date_raw ?? '', weight,
  ];
}

/**
 * Whether an event's day is over everywhere: rows outlive their event by a day and
 * a half, and a map full of last night's concerts reads as broken. Ten hours past
 * midnight UTC it is no longer that evening anywhere in the Americas.
 */
export function isOver(date: string | null, now = Date.now()): boolean {
  if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return false;
  return date.slice(0, 10) < new Date(now - 10 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function decodePins(tuples: unknown): MapPin[] {
  if (!Array.isArray(tuples)) return [];
  const out: MapPin[] = [];
  for (const t of tuples as PinTuple[]) {
    if (!Array.isArray(t) || typeof t[0] !== 'string') continue;
    if (!Number.isFinite(t[2]) || !Number.isFinite(t[3])) continue;
    out.push({
      id: t[0], category: t[1] as Category, lat: t[2], lng: t[3],
      title: t[4] ?? '', date: t[5] ?? '', weight: t[6] > 0 ? t[6] : 1,
    });
  }
  return out;
}

/**
 * Thin a worldwide list: at most `perCell` pins per grid cell, mixing categories,
 * with the dropped ones counted into the weight of those kept. The weights of a
 * cell always add up to the number of rows in it.
 */
export function thinPins(rows: PinRow[], cellDeg = 0.3, perCell = 16): PinTuple[] {
  const cells = new Map<string, PinRow[]>();
  for (const r of rows) {
    if (!rowToTuple(r)) continue;
    const key = `${Math.floor(r.lat! / cellDeg)}:${Math.floor(r.lng! / cellDeg)}`;
    const cell = cells.get(key);
    if (cell) cell.push(r); else cells.set(key, [r]);
  }
  const out: PinTuple[] = [];
  for (const cell of cells.values()) {
    const kept: PinRow[] = [];
    if (cell.length <= perCell) kept.push(...cell);
    else {
      // Round-robin over the categories, soonest first in each, so one source's
      // hundred concerts don't push out the only market in town.
      const byCat = new Map<string, PinRow[]>();
      for (const r of [...cell].sort((a, b) => (a.event_date_raw ?? '9').localeCompare(b.event_date_raw ?? '9'))) {
        const list = byCat.get(r.category);
        if (list) list.push(r); else byCat.set(r.category, [r]);
      }
      const queues = [...byCat.values()];
      for (let i = 0; kept.length < perCell; i++) {
        const next = queues[i % queues.length].shift();
        if (next) kept.push(next);
      }
    }
    const base = Math.floor(cell.length / kept.length);
    let extra = cell.length - base * kept.length;
    for (const r of kept) out.push(rowToTuple(r, base + (extra-- > 0 ? 1 : 0))!);
  }
  return out;
}

// ── Tiles ────────────────────────────────────────────────────────────────────
// Ordinary slippy-map tiles, at two fixed zooms. Fixed tiles instead of "the
// current viewport" because everyone looking at Vienna then asks for the same
// URL, which the CDN answers without touching the database.

/** Tile zoom → from which map zoom it is used. */
export const PIN_TILE_LEVELS = [
  { tile: 8, fromZoom: 7 },    // a region: events
  { tile: 11, fromZoom: 11 },  // a town: events plus places and things to do
] as const;

export const PIN_TILE_ZOOMS: readonly number[] = PIN_TILE_LEVELS.map(l => l.tile);
const MAX_TILES_PER_VIEW = 9;

export interface Tile { z: number; x: number; y: number }
export interface Box { west: number; south: number; east: number; north: number }

const MAX_LAT = 85.0511;
export const tileKey = (t: Tile) => `${t.z}/${t.x}/${t.y}`;

export function lngLatToTile(lng: number, lat: number, z: number): Tile {
  const n = 2 ** z;
  const la = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180;
  const clamp = (v: number) => Math.max(0, Math.min(n - 1, v));
  const wrapped = ((((lng + 180) % 360) + 360) % 360) / 360;
  return {
    z,
    x: clamp(Math.floor(wrapped * n)),
    y: clamp(Math.floor(((1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2) * n)),
  };
}

export function tileBox({ z, x, y }: Tile): Box {
  const n = 2 ** z;
  const lat = (yy: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * yy) / n))) * 180) / Math.PI;
  return { west: (x / n) * 360 - 180, east: ((x + 1) / n) * 360 - 180, north: lat(y), south: lat(y + 1) };
}

export function isPinTile(z: number, x: number, y: number): boolean {
  if (!PIN_TILE_ZOOMS.includes(z)) return false;
  const n = 2 ** z;
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < n && y < n;
}

export const inBox = (b: Box, lat: number, lng: number) =>
  lng >= b.west && lng < b.east && lat > b.south && lat <= b.north;

/**
 * The tiles covering a view, nearest its centre first and capped: a huge desktop
 * window gets its middle filled rather than firing dozens of requests.
 */
export function tilesForView(view: Box, zoom: number): Tile[] {
  const level = [...PIN_TILE_LEVELS].reverse().find(l => zoom >= l.fromZoom);
  if (!level) return [];
  const z = level.tile;
  const n = 2 ** z;
  const a = lngLatToTile(view.west, view.north, z);
  const b = lngLatToTile(view.east, view.south, z);
  const spanX = ((b.x - a.x) % n + n) % n;  // across the date line too
  const cx = spanX / 2, cy = (a.y + b.y) / 2;
  const out: { t: Tile; d: number }[] = [];
  for (let i = 0; i <= Math.min(spanX, 12); i++) {
    for (let y = a.y; y <= Math.min(b.y, a.y + 12); y++) {
      out.push({ t: { z, x: (a.x + i) % n, y }, d: Math.hypot(i - cx, y - cy) });
    }
  }
  return out.sort((p, q) => p.d - q.d).slice(0, MAX_TILES_PER_VIEW).map(o => o.t);
}

/**
 * The pins to draw: everything from the loaded tiles, plus the thinned world
 * pins outside them. Inside a loaded tile the world pins must go — their weight
 * stands for the very events the tile just delivered one by one.
 */
export function mergePins(world: MapPin[], tiles: Map<string, { tile: Tile; pins: MapPin[] }>): MapPin[] {
  if (tiles.size === 0) return world;
  const loaded = [...tiles.values()];
  const boxes = loaded.map(l => tileBox(l.tile));
  const seen = new Set<string>();
  const out: MapPin[] = [];
  // Finest tiles first; a region tile and a town tile overlap.
  for (const l of loaded.sort((a, b) => b.tile.z - a.tile.z)) {
    for (const p of l.pins) if (!seen.has(p.id)) { seen.add(p.id); out.push(p); }
  }
  for (const p of world) {
    if (seen.has(p.id) || boxes.some(b => inBox(b, p.lat, p.lng))) continue;
    out.push(p);
  }
  return out;
}

// ── Pin → post ───────────────────────────────────────────────────────────────

/** "2026-12-31" → "31 Dec 2026". Anything else comes back unchanged. */
export function pinDate(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso;
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Enough of a post to show and route to while the full one is on its way. */
export function pinToPost(pin: MapPin): Post {
  return {
    id: pin.id,
    user: { id: 'nova', name: 'Nova', username: 'nova', avatar: '', bio: '', followers: 0, following: 0, posts: 0 },
    image: '',
    title: pin.title,
    caption: pin.title,
    likes: 0, comments: 0, category: pin.category, hashtags: [], timestamp: 0,
    location: { name: '', lat: pin.lat, lng: pin.lng },
    saved: false, liked: false,
    isEvent: !!pin.date,
    eventDate: pin.date ? pinDate(pin.date) : undefined,
    eventDateRaw: pin.date || undefined,
  };
}
