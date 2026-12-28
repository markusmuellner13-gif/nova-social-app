// How far the page's layout viewport stops short of the REAL bottom of the
// screen, and which OS is drawing the system bar there.
//
// Why this is measured rather than assumed: an iPhone home-screen web app with a
// translucent status bar lays the page out starting BEHIND the status bar, but
// (on several iOS versions) still reports a viewport that is one status bar too
// short. `bottom: 0` then means "47–62px above the glass", and the tab bar
// floats. No CSS unit exposes that gap; comparing against `screen.height` does.
//
// Pure, so every device shape is a unit test instead of a hope.

export interface FrameMetrics {
  ios: boolean;
  /** Launched from the home screen (no browser UI around the page). */
  standalone: boolean;
  /** iOS always reports these in PORTRAIT, whatever way the phone is held. */
  screenWidth: number;
  screenHeight: number;
  innerWidth: number;
  innerHeight: number;
  /** Resolved env(safe-area-inset-top), px. */
  insetTop: number;
}

/** No status bar / Dynamic Island is taller than this; more means a keyboard. */
export const MAX_GAP_PX = 100;

export function viewportGap(m: FrameMetrics): number {
  if (!m.ios || !m.standalone) return 0;                    // a browser's own toolbar is not a gap
  if (m.innerWidth !== m.screenWidth) return 0;             // landscape, or an iPad split view
  // Inset 0 means the page starts BELOW the status bar, so being shorter than
  // the screen is correct and shifting down would push the bar off the glass.
  if (m.insetTop < 20) return 0;
  const gap = Math.round(m.screenHeight - m.innerHeight);
  return gap > 0 && gap <= MAX_GAP_PX ? gap : 0;
}

export type DeviceOs = 'ios' | 'android' | 'other';

export function detectOs(ua: string, maxTouchPoints = 0): DeviceOs {
  if (/android/i.test(ua)) return 'android';
  // iPadOS calls itself a Mac; a Mac with a touchscreen is an iPad.
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && maxTouchPoints > 1)) return 'ios';
  return 'other';
}
