'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { LocationState } from '@/types';
import { getPosition, watchPosition, geolocationAvailable, ensureLocationPermission, checkLocationPermission, type GeoWatch } from '@/lib/geolocate';
import { geocodeWaitMs, metresBetween, shouldCommit, shouldSwitchCity, type LivePoint } from '@/lib/liveLocation';
import { clearManual, gpsWorkedBefore, isManualLocation, locationAnsweredRecently, manualPickLapsed, markManual, noteGpsWorks, noteLocationAnswer } from '@/lib/locationMode';
import { lookupPlace } from '@/lib/lookupPlace';
import type { ResolvedPlace } from '@/lib/placeKind';
import { isNative } from '@/lib/native';
import { isIosHomeScreenApp } from '@/lib/deviceFrame';

type PermissionStatus = 'loading' | 'granted' | 'denied' | 'prompt';

interface UseLocationReturn {
  location: LocationState | null;
  permission: PermissionStatus;
  /** Showing the last known place without following, so as not to ask again. */
  paused: boolean;
  /** Follow the device. Resolves false when no position could be obtained. */
  requestLocation: () => Promise<boolean>;
  setLocationEnabled: (enabled: boolean) => void;
  setManualLocation: (loc: LocationState) => void;
}

const STORAGE_KEY = 'nova_location_v1';
/** Away at least this long → the next fix is an arrival, not a drive-by. */
const AWAY_MS = 60_000;
/** While a new town waits to be confirmed, look again this often. */
const PENDING_CHECK_MS = 10_000;
const RETRY_MIN_MS = 10_000;
const RETRY_MAX_MS = 120_000;

// Never persist a failed geocode — a cached blank city would label every post
// wrong until the user clears storage.
function persistLocation(loc: LocationState) {
  if (!loc.city || loc.city === 'Unknown City') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(loc));
    localStorage.setItem('nova_last_city', loc.city);
  } catch { /* private mode / storage full */ }
}

function readCached(): LocationState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocationState;
    if (parsed.city && parsed.city !== 'Unknown City') return parsed;
    localStorage.removeItem(STORAGE_KEY);   // bad cache from an older version
  } catch { /* ignore */ }
  return null;
}

/** May we read the position without surprising the user with a dialog? */
async function gpsAllowed(): Promise<boolean> {
  if (!geolocationAvailable()) return false;
  if (isNative()) return checkLocationPermission();
  try {
    const { state } = await navigator.permissions.query({ name: 'geolocation' });
    if (state !== 'prompt') return state === 'granted';
  } catch { /* no Permissions API */ }
  // iOS Safari keeps saying "prompt" for sites it has already allowed.
  return gpsWorkedBefore();
}

/** Would reading the position now bring up a dialog the user has only just answered? */
async function wouldAskAgain(): Promise<boolean> {
  if (isNative() || !isIosHomeScreenApp() || !locationAnsweredRecently()) return false;
  try {
    return (await navigator.permissions.query({ name: 'geolocation' })).state !== 'granted';
  } catch { return true; }
}

export function useLocation(): UseLocationReturn {
  const [location, setLocation] = useState<LocationState | null>(null);
  const [permission, setPermission] = useState<PermissionStatus>('loading');
  const [paused, setPaused] = useState(false);
  // Bumped whenever the manual/GPS mode flips, so the live watch re-evaluates.
  const [modeTick, setModeTick] = useState(0);

  // The live state machine. Refs, not state: it advances on GPS callbacks and
  // timers, and only its OUTCOME (a new `location`) should render anything.
  const shownRef     = useRef<LocationState | null>(null);
  const committedRef = useRef<LivePoint | null>(null);
  const geocodedRef  = useRef<{ at: number; point: LivePoint } | null>(null);
  // Where the shown town was last confirmed, and the town waiting to replace it.
  const cityAnchorRef = useRef<LivePoint | null>(null);
  const pendingRef   = useRef<{ place: ResolvedPlace; since: number } | null>(null);
  const answeredRef  = useRef(0);
  const speedRef     = useRef<{ kmh: number; at: number; point: LivePoint } | null>(null);
  const arrivingRef  = useRef(true);
  const busyRef      = useRef(false);
  const failsRef     = useRef(0);
  const timerRef     = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepRef      = useRef<() => void>(() => {});

  const show = useCallback((next: LocationState) => {
    shownRef.current = next;
    setLocation(next);
    persistLocation(next);
  }, []);

  const applyPlace = useCallback((place: ResolvedPlace, at: LivePoint) => {
    pendingRef.current = null;
    arrivingRef.current = false;
    cityAnchorRef.current = at;
    show({
      ...place, lat: at.lat, lng: at.lng, accuracy: at.accuracy,
      country: place.country || 'Unknown', enabled: true, live: true,
    });
  }, [show]);

  /** The one place that decides what happens next; safe to call at any time. */
  const step = useCallback(() => {
    const later = (ms: number) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => stepRef.current(), ms);
    };
    const at = committedRef.current;
    if (!at || busyRef.current || isManualLocation() || document.visibilityState !== 'visible') return;

    // A different town is waiting: has the user arrived, or are they passing by?
    const pending = pendingRef.current;
    if (pending) {
      const s = speedRef.current;
      // A phone at rest stops reporting, so an old speed reading means standing.
      const speedKmh = arrivingRef.current || !s ? null : Date.now() - s.at > 30_000 ? 0 : s.kmh;
      const anchor = cityAnchorRef.current;
      if (shouldSwitchCity({
        speedKmh,
        msInNewCity: Date.now() - pending.since,
        kmFromShownCity: anchor ? metresBetween(anchor, at) / 1000 : Infinity,
      })) {
        applyPlace(pending.place, at);
      }
    }

    const wait = geocodeWaitMs(at, geocodedRef.current, Date.now());
    if (wait === null) { if (pendingRef.current) later(PENDING_CHECK_MS); return; }
    if (wait > 0) { later(wait); return; }

    busyRef.current = true;
    void lookupPlace(at.lat, at.lng).then(place => {
      busyRef.current = false;
      if (isManualLocation()) return;
      if (!place) {
        // Keep the last good name and ask again — a failed lookup must not leave
        // the app in the previous town.
        failsRef.current += 1;
        if (!shownRef.current) {
          show({ lat: at.lat, lng: at.lng, accuracy: at.accuracy, city: '', country: '', countryCode: '', enabled: true, live: true });
        }
        later(Math.min(RETRY_MIN_MS * 2 ** (failsRef.current - 1), RETRY_MAX_MS));
        return;
      }
      failsRef.current = 0;
      geocodedRef.current = { at: Date.now(), point: at };
      const here = committedRef.current ?? at;
      const shownCity = shownRef.current?.city;
      if (!shownCity || shownCity === place.city) {
        applyPlace(place, here);
      } else {
        const same = pendingRef.current?.place.city === place.city ? pendingRef.current : null;
        pendingRef.current = { place, since: same?.since ?? Date.now() };
      }
      stepRef.current();
    });
  }, [applyPlace, show]);
  useEffect(() => { stepRef.current = step; }, [step]);

  const onFix = useCallback((fix: LivePoint) => {
    if (isManualLocation()) return;
    const now = Date.now();
    if (now - answeredRef.current > 30_000) {
      answeredRef.current = now;
      noteGpsWorks(true);
      noteLocationAnswer();
    }

    const s = speedRef.current;
    if (!s) speedRef.current = { kmh: 0, at: now, point: fix };
    else if (now - s.at >= 3_000) {
      const m = metresBetween(s.point, fix);
      const noise = Math.max(s.point.accuracy ?? 0, fix.accuracy ?? 0);
      speedRef.current = { kmh: m > noise ? (m / (now - s.at)) * 3_600 : 0, at: now, point: fix };
    }

    if (shouldCommit(fix, committedRef.current)) {
      committedRef.current = fix;
      const shown = shownRef.current;
      // Far enough that the name may have changed: the position waits for the
      // name (applyPlace sets both). "Vienna" pinned at a spot in Semmering
      // would load a mix of the two.
      if (shown?.city && !pendingRef.current && geocodeWaitMs(fix, geocodedRef.current, now) === null) {
        show({ ...shown, lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, live: true });
      }
    }
    stepRef.current();
  }, [show]);

  const oneFix = useCallback(async (prompt: boolean): Promise<boolean> => {
    // The network fix answers in a second; GPS is the fallback, and the live
    // watch sharpens whichever one arrives.
    const fix = await getPosition({ enableHighAccuracy: false, timeout: 8_000, maximumAge: 30_000, prompt })
      ?? await getPosition({ enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000, prompt });
    if (!fix) return false;
    clearManual();
    onFix(fix);
    return true;
  }, [onFix]);

  /** Forget where we were: the next fix decides everything afresh. */
  const startFresh = useCallback(() => {
    committedRef.current = null;
    geocodedRef.current = null;
    pendingRef.current = null;
    speedRef.current = null;
    arrivingRef.current = true;
  }, []);

  // ── Launch ────────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    let status: globalThis.PermissionStatus | null = null;
    void (async () => {
      const cached = readCached();

      if (cached && isManualLocation()) {
        // A city picked by hand earlier today stays; one from yesterday gives
        // way to where the user is now — if we are able to find out.
        if (manualPickLapsed() && !(await wouldAskAgain()) && await gpsAllowed() && await oneFix(false)) {
          if (!cancelled) setPermission('granted');
          return;
        }
        if (cancelled) return;
        shownRef.current = cached;
        setLocation(cached);
        setPermission('granted');
        return;
      }

      if (cached) {
        // Show the last town at once; the live watch below corrects it.
        shownRef.current = cached;
        cityAnchorRef.current = { lat: cached.lat, lng: cached.lng };
        setLocation({ ...cached, live: false });
        const hold = await wouldAskAgain();
        if (cancelled) return;
        setPaused(hold);
        setPermission('granted');
        return;
      }

      if (isNative()) {
        // On native the OS owns permission state. Only fetch silently when it is
        // already granted, so launching never fires an unprompted dialog.
        const ok = await checkLocationPermission();
        if (!cancelled) setPermission(ok ? 'granted' : 'prompt');
        return;
      }
      try {
        status = await navigator.permissions.query({ name: 'geolocation' });
        if (cancelled) return;
        setPermission(status.state);
        // Allowed or blocked from the browser's own settings, mid-session.
        status.onchange = () => { if (status) setPermission(status.state); };
      } catch {
        if (!cancelled) setPermission('prompt');
      }
    })();
    return () => { cancelled = true; if (status) status.onchange = null; };
  // Mount-only on purpose: this reads the cache and the permission state once.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const requestLocation = useCallback(async () => {
    if (!geolocationAvailable()) { setPermission('denied'); return false; }
    if (!shownRef.current) setPermission('loading');
    startFresh();
    // A deliberate user action, so this is the right moment to raise the OS
    // permission dialog on native (a no-op on web, where the browser prompts).
    const wasManual = isManualLocation();
    const ok = (await ensureLocationPermission()) && await oneFix(true);
    if (!ok) {
      noteGpsWorks(false);
      answeredRef.current = 0;
      if (!wasManual) setPermission('denied');
      return false;
    }
    setPaused(false);
    setPermission('granted');
    setModeTick(t => t + 1);
    return true;
  }, [oneFix, startFresh]);

  const setLocationEnabled = useCallback((enabled: boolean) => {
    if (shownRef.current) show({ ...shownRef.current, enabled });
    if (!enabled) setPermission('denied');
  }, [show]);

  // A city the user picked by hand (City Explorer). AppShell mirrors this state
  // into the global context, so the feed reloads for it immediately; marking it
  // manual stops GPS from overriding it for the rest of the visit.
  const setManualLocation = useCallback((loc: LocationState) => {
    markManual();
    startFresh();
    if (timerRef.current) clearTimeout(timerRef.current);
    show({ ...loc, enabled: true, live: false });
    setPermission('granted');
    setModeTick(t => t + 1);
  }, [show, startFresh]);

  // ── Live location ─────────────────────────────────────────────────────────
  // Unless a city was picked by hand, the app follows the phone for as long as
  // it is on screen: every real move updates the position, and a new town
  // reloads the feed for it. The watch stops in the background.
  const enabled = location?.enabled !== false;

  // Allowed, but the first position is still on its way: report "loading" so the
  // feed waits for the real town instead of guessing one from the IP address.
  // Bounded — a phone that never gets a fix must not hold the feed back.
  const [gaveUp, setGaveUp] = useState(false);
  const resolving = permission === 'granted' && !location && !gaveUp;
  useEffect(() => {
    if (!resolving) return;
    const t = setTimeout(() => setGaveUp(true), 9_000);
    return () => clearTimeout(t);
  }, [resolving]);

  // Paused, and the app was left open in the background past the quiet period.
  useEffect(() => {
    if (!paused) return;
    const check = () => {
      if (document.visibilityState === 'visible' && !locationAnsweredRecently()) setPaused(false);
    };
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, [paused]);

  useEffect(() => {
    if (permission !== 'granted' || !enabled || paused || !geolocationAvailable()) return;
    let watch: GeoWatch | null = null;
    let hiddenAt = 0;

    // "Don't allow": leave them alone for a while instead of asking next launch.
    const onRefused = (denied?: boolean) => {
      if (!denied) return;
      noteLocationAnswer();
      setPaused(true);
    };
    const start = () => {
      if (watch || isManualLocation() || document.visibilityState !== 'visible') return;
      watch = watchPosition(onFix, onRefused, { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 });
    };
    const stop = () => { watch?.clear(); watch = null; };
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') { hiddenAt = Date.now(); stop(); return; }
      if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) {
        arrivingRef.current = true;
        speedRef.current = null;
      }
      if (manualPickLapsed()) {
        void gpsAllowed().then(ok => (ok ? oneFix(false) : false)).then(ok => { if (ok) setModeTick(t => t + 1); });
        return;
      }
      start();
      stepRef.current();
    };
    const onOnline = () => { failsRef.current = 0; stepRef.current(); };

    start();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onVisibility);
      window.removeEventListener('online', onOnline);
      if (timerRef.current) clearTimeout(timerRef.current);
      stop();
    };
  }, [permission, modeTick, enabled, paused, onFix, oneFix]);

  return { location, permission: resolving ? 'loading' : permission, paused: paused && !!location && location.live !== true && !isManualLocation(), requestLocation, setLocationEnabled, setManualLocation };
}
