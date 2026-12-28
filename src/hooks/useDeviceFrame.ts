'use client';

import { useLayoutEffect } from 'react';
import { detectOs, viewportGap } from '@/lib/deviceFrame';

function isTyping(): boolean {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
}

/** env() can't be read from JS directly — resolve it through a probe element. */
function readInsetTop(): number {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:0;visibility:hidden;pointer-events:none;height:env(safe-area-inset-top,0px)';
  document.body.appendChild(probe);
  const h = probe.getBoundingClientRect().height;
  probe.remove();
  return h;
}

/**
 * Fits the app frame to the real screen of whatever device this is: tags <html>
 * with the OS (the bottom bar's clearance differs per system bar) and publishes
 * `--nova-vgap`, the strip an iPhone home-screen app is short of the glass.
 * globals.css does the rest. Re-measured whenever the window can have changed.
 */
export function useDeviceFrame(): void {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const os = detectOs(navigator.userAgent, navigator.maxTouchPoints);
    root.dataset.os = os;
    if (os !== 'ios') return;

    let last = -1;
    const measure = () => {
      if (isTyping()) return;   // the keyboard, not the device, is what changed
      const standalone = window.matchMedia('(display-mode: standalone)').matches
        || (navigator as Navigator & { standalone?: boolean }).standalone === true;
      const gap = viewportGap({
        ios: true, standalone,
        screenWidth: screen.width, screenHeight: screen.height,
        innerWidth: window.innerWidth, innerHeight: window.innerHeight,
        insetTop: readInsetTop(),
      });
      if (gap === last) return;
      last = gap;
      root.style.setProperty('--nova-vgap', `${gap}px`);
      root.toggleAttribute('data-vgap', gap > 0);
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => { clearTimeout(timer); timer = setTimeout(measure, 350); };
    const onResize = () => { measure(); settle(); };
    // iOS can leave the page scrolled up after the keyboard closes, which lifts
    // the whole fixed frame off the bottom until something scrolls it back.
    const onBlur = () => {
      setTimeout(() => { if (!isTyping() && window.scrollY !== 0) window.scrollTo(0, 0); }, 120);
      settle();
    };

    measure();
    settle();   // the first launch reports its final size a beat late
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', settle);
    window.addEventListener('pageshow', settle);
    document.addEventListener('visibilitychange', settle);
    document.addEventListener('focusout', onBlur);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', settle);
      window.removeEventListener('pageshow', settle);
      document.removeEventListener('visibilitychange', settle);
      document.removeEventListener('focusout', onBlur);
    };
  }, []);
}
