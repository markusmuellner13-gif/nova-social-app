// Which OS is drawing the system bar at the bottom of the screen.
//
// There used to be a second half here that measured how far an iPhone home-screen
// app stops short of the glass and pushed the whole frame down by that much. It
// hid the tab bar: iOS 26 (WebKit bug 301108) makes the web view itself one status
// bar too short, and paints NOTHING below its edge — so the shifted buttons landed
// in a black stripe. Content must never be moved past the viewport; globals.css
// asks iOS for the full height instead, and the bar stays inside whatever we get.

export type DeviceOs = 'ios' | 'android' | 'other';

export function detectOs(ua: string, maxTouchPoints = 0): DeviceOs {
  if (/android/i.test(ua)) return 'android';
  // iPadOS calls itself a Mac; a Mac with a touchscreen is an iPad.
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && maxTouchPoints > 1)) return 'ios';
  return 'other';
}

/** Launched from an iPhone/iPad home screen as a web app (not the store app). */
export function isIosHomeScreenApp(): boolean {
  if (typeof window === 'undefined') return false;
  return detectOs(navigator.userAgent, navigator.maxTouchPoints) === 'ios'
    && ((navigator as Navigator & { standalone?: boolean }).standalone === true
      || window.matchMedia?.('(display-mode: standalone)').matches === true);
}
