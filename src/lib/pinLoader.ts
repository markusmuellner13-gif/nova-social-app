import type { Post } from '@/types';
import { apiUrl } from './apiBase';
import {
  decodePins, mergePins, tileKey, tilesForView,
  type Box, type MapPin, type Tile,
} from './mapPins';

// Client side of /api/map: the worldwide pins once, then tiles for whatever the
// user zooms into. One instance is shared by every map in the app (`mapPins()`),
// so going from the globe to navigation doesn't load anything twice.

const RETRY_MS = [4_000, 15_000];
const TILE_FRESH_MS = 15 * 60_000;
const MAX_TILES_KEPT = 60;
const TILE_RETRY_MS = 8_000;

export type PinState = 'loading' | 'ready' | 'unavailable';

export class PinLoader {
  private world: MapPin[] = [];
  private tiles = new Map<string, { tile: Tile; pins: MapPin[]; at: number }>();
  private inFlight = new Set<string>();
  private pausedUntil = 0;
  private listeners = new Set<() => void>();
  private worldLoad: Promise<void> | null = null;
  private merged: MapPin[] | null = null;
  count = 0;
  /** Museums, castles, ski areas, cafés… — everything that isn't dated. */
  places = 0;
  state: PinState = 'loading';

  pins(): MapPin[] {
    return (this.merged ??= mergePins(this.world, this.tiles));
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private changed() {
    this.merged = null;
    for (const fn of this.listeners) fn();
  }

  /** The worldwide set. Safe to call repeatedly; a failed load can be retried. */
  loadWorld(): Promise<void> {
    if (this.state === 'ready') return Promise.resolve();
    return (this.worldLoad ??= this.fetchWorld().finally(() => { this.worldLoad = null; }));
  }

  private async fetchWorld() {
    if (this.state !== 'loading') { this.state = 'loading'; this.changed(); }
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(apiUrl('/api/map'));
        const data = res.ok ? ((await res.json()) as { pins?: unknown; count?: number; places?: number }) : null;
        const pins = decodePins(data?.pins);
        if (pins.length === 0) throw new Error('empty');
        this.world = pins;
        this.count = data?.count ?? pins.length;
        this.places = data?.places ?? 0;
        this.state = 'ready';
        this.changed();
        return;
      } catch {
        if (attempt >= RETRY_MS.length) { this.state = 'unavailable'; this.changed(); return; }
        await new Promise(r => setTimeout(r, RETRY_MS[attempt]));
      }
    }
  }

  /** Load the tiles covering a view, if the map is close enough for tiles. */
  async loadView(view: Box, zoom: number): Promise<void> {
    const now = Date.now();
    if (now < this.pausedUntil) return;
    const want = tilesForView(view, zoom).filter(t => {
      const key = tileKey(t);
      const have = this.tiles.get(key);
      return !this.inFlight.has(key) && !(have && now - have.at < TILE_FRESH_MS);
    });
    if (want.length === 0) return;
    let got = 0;
    await Promise.all(want.map(async tile => {
      const key = tileKey(tile);
      this.inFlight.add(key);
      try {
        const res = await fetch(apiUrl(`/api/map?z=${tile.z}&x=${tile.x}&y=${tile.y}`));
        if (!res.ok) {
          // Throttled or briefly down: wait, keep what is drawn, try again on the
          // next move. Never treat it as "nothing here".
          this.pausedUntil = Date.now() + TILE_RETRY_MS;
          return;
        }
        const data = (await res.json()) as { pins?: unknown };
        this.tiles.delete(key);
        this.tiles.set(key, { tile, pins: decodePins(data.pins), at: Date.now() });
        got++;
      } catch { /* offline: the next move retries */ } finally {
        this.inFlight.delete(key);
      }
    }));
    if (got === 0) return;
    // Oldest first out, so an evening of browsing doesn't grow without bound.
    for (const key of this.tiles.keys()) {
      if (this.tiles.size <= MAX_TILES_KEPT) break;
      this.tiles.delete(key);
    }
    this.changed();
  }
}

let shared: PinLoader | null = null;
export const mapPins = (): PinLoader => (shared ??= new PinLoader());

const fullPosts = new Map<string, Post>();

/** The whole post behind a pin, or null when it can't be had right now. */
export async function fetchFullPost(id: string): Promise<Post | null> {
  const hit = fullPosts.get(id);
  if (hit) return hit;
  try {
    const res = await fetch(apiUrl(`/api/map?id=${encodeURIComponent(id)}`));
    if (!res.ok) return null;
    const post = ((await res.json()) as { post?: Post | null }).post ?? null;
    if (post) {
      if (fullPosts.size > 200) fullPosts.clear();
      fullPosts.set(id, post);
    }
    return post;
  } catch {
    return null;
  }
}
