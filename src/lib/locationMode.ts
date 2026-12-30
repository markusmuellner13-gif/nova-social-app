// Is the app following the phone, or showing a city the user picked by hand?
//
// Following is the default. A hand-picked city used to switch it off for good —
// one look at Rome and the app never tracked the user again, with no way back in
// the UI. A pick is now a VISIT: it holds for the session and lapses after a few
// hours, so opening the app the next morning shows where the user actually is.

const MANUAL_KEY = 'nova_location_manual';
const GPS_OK_KEY = 'nova_gps_ok';
export const MANUAL_TTL_MS = 3 * 60 * 60 * 1000;

/** The stored value is when the pick was made; the old app stored a bare '1'. */
export function manualPickState(raw: string | null, now: number): 'none' | 'active' | 'lapsed' {
  if (!raw) return 'none';
  const at = Number(raw);
  if (!Number.isFinite(at) || at < 1e12) return 'lapsed';
  return now - at < MANUAL_TTL_MS ? 'active' : 'lapsed';
}

function read(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

/** True while the app shows a hand-picked city (lapsed or not). */
export function isManualLocation(): boolean {
  return typeof window !== 'undefined' && read(MANUAL_KEY) !== null;
}
export function manualPickLapsed(): boolean {
  return typeof window !== 'undefined' && manualPickState(read(MANUAL_KEY), Date.now()) === 'lapsed';
}
export function markManual(): void {
  try { window.localStorage.setItem(MANUAL_KEY, String(Date.now())); } catch { /* private mode */ }
}
export function clearManual(): void {
  try { window.localStorage.removeItem(MANUAL_KEY); } catch { /* private mode */ }
}

// ── iPhone home-screen web app ───────────────────────────────────────────────
// iOS forgets a web app's location permission every time it is closed, and there
// is no way for a page to keep it (the store app asks once). So the app does not
// ask on every launch: for a few hours after the last answer it opens on the last
// known place, with a button to update it.
const ANSWERED_KEY = 'nova_location_answered_at';
export const ASK_AGAIN_MS = 4 * 60 * 60 * 1000;

export function answeredRecently(raw: string | null, now: number): boolean {
  const at = Number(raw);
  return !!raw && Number.isFinite(at) && at <= now && now - at < ASK_AGAIN_MS;
}
export function locationAnsweredRecently(): boolean {
  return typeof window !== 'undefined' && answeredRecently(read(ANSWERED_KEY), Date.now());
}
/** The user (or the phone) has just answered: a position arrived, or a refusal. */
export function noteLocationAnswer(): void {
  try { window.localStorage.setItem(ANSWERED_KEY, String(Date.now())); } catch { /* private mode */ }
}

/** Remember that this device has given us a position before. */
export function noteGpsWorks(ok: boolean): void {
  try { if (ok) window.localStorage.setItem(GPS_OK_KEY, '1'); else window.localStorage.removeItem(GPS_OK_KEY); } catch { /* private mode */ }
}
export function gpsWorkedBefore(): boolean {
  return typeof window !== 'undefined' && read(GPS_OK_KEY) === '1';
}
