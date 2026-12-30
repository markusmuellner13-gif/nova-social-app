'use client';

import { useLayoutEffect } from 'react';
import { detectOs } from '@/lib/deviceFrame';

function isTyping(): boolean {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
}

/**
 * Tags <html> with the OS (the bottom bar's clearance differs per system bar) and
 * keeps the page scrolled to its origin. The app scrolls inside its own panels, so
 * the PAGE must never be scrolled: iOS leaves it pushed up after the keyboard
 * closes or the phone is rotated, which lifts the tab bar off the bottom.
 */
export function useDeviceFrame(): void {
  useLayoutEffect(() => {
    const os = detectOs(navigator.userAgent, navigator.maxTouchPoints);
    document.documentElement.dataset.os = os;
    if (os !== 'ios') return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (!isTyping() && window.scrollY !== 0) window.scrollTo(0, 0); }, 120);
    };
    settle();
    window.addEventListener('resize', settle);
    window.addEventListener('orientationchange', settle);
    window.addEventListener('pageshow', settle);
    document.addEventListener('visibilitychange', settle);
    document.addEventListener('focusout', settle);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', settle);
      window.removeEventListener('orientationchange', settle);
      window.removeEventListener('pageshow', settle);
      document.removeEventListener('visibilitychange', settle);
      document.removeEventListener('focusout', settle);
    };
  }, []);
}
