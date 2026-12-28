// Decides what a new live GPS fix should change. Kept pure (no React, no
// browser APIs) so the thresholds are unit-tested rather than eyeballed.
//
// Three separate decisions, because they fail in different ways:
//   • commit  — re-renders everything that reads the location and re-stamps
//     every post's distance. Cheap, but pointless for GPS jitter.
//   • geocode — what is this place called? Goes through our own cached
//     /api/geocode, so it can be asked often enough to follow a train.
//   • switch  — a new town reloads the whole feed. Right on arrival, wrong for
//     every village the train passes while the user is reading.

export interface LivePoint {
  lat: number;
  lng: number;
  accuracy?: number;
}

/** Ignore movement smaller than this — it's GPS noise, not the user walking. */
export const COMMIT_MIN_M = 60;
/** Re-resolve the place name after moving this far from the last lookup. */
export const REGEOCODE_MIN_M = 300;
/** …but never more often than this, however fast the user is travelling. */
export const REGEOCODE_MIN_INTERVAL_MS = 15_000;
/** A fix vaguer than this only counts if it proves a move bigger than its error. */
export const MAX_USEFUL_ACCURACY_M = 2_000;

const toRad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function metresBetween(a: LivePoint, b: LivePoint): number {
  const R = 6_371_000;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

/** Should this fix become the app's position? */
export function shouldCommit(fix: LivePoint, committed: LivePoint | null): boolean {
  if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lng)) return false;
  if (!committed) return true;   // a vague position beats none
  const moved = metresBetween(committed, fix);
  const acc = fix.accuracy ?? 0;
  // iPhones with "Precise Location" off report kilometres of error. Such a fix
  // can't place the user in a street, but Vienna → Semmering it can prove.
  // These used to be dropped outright, so those users were never tracked.
  if (acc > MAX_USEFUL_ACCURACY_M) return moved > acc * 1.5;
  // A clearly sharper fix of the same spot is worth taking even without a move —
  // the first fix after launch is often a coarse network guess.
  const sharper = committed.accuracy !== undefined && fix.accuracy !== undefined
    && fix.accuracy < committed.accuracy * 0.5 && committed.accuracy - fix.accuracy > 50;
  return sharper || moved >= Math.max(COMMIT_MIN_M, Math.min(acc, 500));
}

/**
 * How long until the place name needs resolving again: 0 = now, null = not at
 * all. Returning the WAIT matters: the old check just said "too soon", and if
 * the user then stopped moving nothing ever asked again — the app stayed in the
 * previous town for good.
 */
export function geocodeWaitMs(
  at: LivePoint | null, last: { at: number; point: LivePoint } | null, now: number,
): number | null {
  if (!at) return null;
  if (!last) return 0;
  if (metresBetween(last.point, at) < REGEOCODE_MIN_M) return null;
  return Math.max(0, REGEOCODE_MIN_INTERVAL_MS - (now - last.at));
}

/** Slower than this counts as being somewhere rather than passing through. */
export const PASSING_SPEED_KMH = 35;
/** In a new town this long → they are there, even in slow-and-go traffic. */
export const SETTLED_MS = 60_000;
/** Further than this from the town still on screen → it is plainly wrong. */
export const STALE_CITY_KM = 12;

/** The phone resolved to a different town. Switch the feed to it now? */
export function shouldSwitchCity(o: {
  /** Current speed, or null when unknown (e.g. just opened the app). */
  speedKmh: number | null;
  msInNewCity: number;
  kmFromShownCity: number;
}): boolean {
  if (o.speedKmh === null || o.speedKmh < PASSING_SPEED_KMH) return true;
  return o.msInNewCity >= SETTLED_MS || o.kmFromShownCity >= STALE_CITY_KM;
}

/** Rounded coordinate for effect dependencies: ~1.1 km at 2 decimals. */
export function coarse(n: number | undefined, decimals = 2): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

/**
 * Re-measure every post's distance from where the user is NOW. The server
 * stamps `distanceKm` relative to the position the page was fetched for, so
 * once the user walks on, those numbers (and everything ranked on them — the
 * local/nearby split, the brain's proximity feature) go stale. Posts whose
 * distance barely changed keep their identity, so memoised cards don't
 * re-render for nothing.
 */
export function restampDistances<T extends { location?: { lat: number; lng: number } | null; distanceKm?: number }>(
  posts: T[], lat: number | undefined, lng: number | undefined,
): T[] {
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return posts;
  if (lat === 0 && lng === 0) return posts;
  let changed = false;
  const out = posts.map(p => {
    const loc = p.location;
    if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lng) || (loc.lat === 0 && loc.lng === 0)) return p;
    const km = Math.round(metresBetween({ lat, lng }, loc) / 10) / 100;
    if (typeof p.distanceKm === 'number' && Math.abs(p.distanceKm - km) < 0.05) return p;
    changed = true;
    return { ...p, distanceKm: km };
  });
  return changed ? out : posts;
}

/** How far the user must move inside one city before the feed is re-fetched. */
export const FEED_REFRESH_MOVE_M = 1_500;
