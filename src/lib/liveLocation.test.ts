import { describe, it, expect } from 'vitest';
import {
  shouldCommit, geocodeWaitMs, shouldSwitchCity, metresBetween, coarse, restampDistances,
  COMMIT_MIN_M, REGEOCODE_MIN_INTERVAL_MS,
} from './liveLocation';

// Stephansplatz, Vienna, and points offset north by a given number of metres.
const BASE = { lat: 48.2085, lng: 16.3721 };
const north = (m: number, accuracy?: number) => ({ lat: BASE.lat + m / 111_320, lng: BASE.lng, accuracy });

describe('metresBetween', () => {
  it('measures a known offset within a metre', () => {
    expect(Math.abs(metresBetween(BASE, north(500)) - 500)).toBeLessThan(1);
  });
});

describe('shouldCommit', () => {
  it('takes the very first fix, even a vague one', () => {
    expect(shouldCommit(north(0, 30), null)).toBe(true);
    expect(shouldCommit(north(0, 8_000), null)).toBe(true);
  });
  it('ignores GPS jitter, including jitter within a fix\'s own error', () => {
    expect(shouldCommit(north(COMMIT_MIN_M - 20, 10), north(0, 10))).toBe(false);
    expect(shouldCommit(north(200, 400), north(0, 30))).toBe(false);
  });
  it('commits a real move', () => {
    expect(shouldCommit(north(120, 15), north(0, 15))).toBe(true);
  });
  it('takes a much sharper fix of the same spot', () => {
    expect(shouldCommit(north(10, 15), north(0, 900))).toBe(true);
  });
  it('drops a vague fix that proves nothing', () => {
    expect(shouldCommit(north(4_000, 5_000), north(0, 30))).toBe(false);
  });
  it('follows an approximate-location iPhone from Vienna to Semmering', () => {
    expect(shouldCommit({ lat: 47.6345, lng: 15.8296, accuracy: 6_000 }, { ...BASE, accuracy: 6_000 })).toBe(true);
  });
  it('drops non-finite coordinates', () => {
    expect(shouldCommit({ lat: NaN, lng: 1 }, null)).toBe(false);
  });
});

describe('geocodeWaitMs', () => {
  const t0 = 1_000_000;
  const last = { at: t0, point: north(0) };
  it('asks at once the first time, and after a real move', () => {
    expect(geocodeWaitMs(north(0), null, t0)).toBe(0);
    expect(geocodeWaitMs(north(800), last, t0 + 60_000)).toBe(0);
  });
  it('keeps the name for a short walk', () => {
    expect(geocodeWaitMs(north(200), last, t0 + 120_000)).toBeNull();
  });
  it('postpones instead of forgetting when asked too soon', () => {
    expect(geocodeWaitMs(north(3_000), last, t0 + 5_000)).toBe(REGEOCODE_MIN_INTERVAL_MS - 5_000);
  });
});

describe('shouldSwitchCity', () => {
  it('switches on arrival and when the app was just opened', () => {
    expect(shouldSwitchCity({ speedKmh: null, msInNewCity: 0, kmFromShownCity: 1 })).toBe(true);
    expect(shouldSwitchCity({ speedKmh: 4, msInNewCity: 0, kmFromShownCity: 1 })).toBe(true);
  });
  it('does not reload the feed for every village a train passes', () => {
    expect(shouldSwitchCity({ speedKmh: 120, msInNewCity: 20_000, kmFromShownCity: 5 })).toBe(false);
  });
  it('switches anyway once settled or plainly somewhere else', () => {
    expect(shouldSwitchCity({ speedKmh: 50, msInNewCity: 61_000, kmFromShownCity: 5 })).toBe(true);
    expect(shouldSwitchCity({ speedKmh: 120, msInNewCity: 0, kmFromShownCity: 30 })).toBe(true);
  });
});

describe('coarse', () => {
  it('rounds to about a kilometre so effects ignore small moves', () => {
    expect(coarse(48.20851)).toBe(48.21);
    expect(coarse(undefined)).toBe(0);
  });
});

describe('restampDistances', () => {
  const post = (lat: number, lng: number, distanceKm?: number) => ({ id: 'x', location: { lat, lng }, distanceKm });

  it('measures from the live position', () => {
    const [p] = restampDistances([post(BASE.lat + 1 / 111.32, BASE.lng, 9)], BASE.lat, BASE.lng);
    expect(p.distanceKm).toBeCloseTo(1, 1);
  });

  it('keeps the same array when nothing moved meaningfully', () => {
    const posts = [post(BASE.lat, BASE.lng, 0)];
    expect(restampDistances(posts, BASE.lat, BASE.lng)).toBe(posts);
  });

  it('leaves posts without real coordinates alone', () => {
    const posts = [{ id: 'y', location: { lat: 0, lng: 0 }, distanceKm: 3 }];
    expect(restampDistances(posts, BASE.lat, BASE.lng)).toBe(posts);
  });

  it('does nothing without a user position', () => {
    const posts = [post(1, 1, 2)];
    expect(restampDistances(posts, undefined, undefined)).toBe(posts);
  });
});
