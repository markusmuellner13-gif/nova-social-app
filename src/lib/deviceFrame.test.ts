import { describe, it, expect } from 'vitest';
import { viewportGap, detectOs, type FrameMetrics } from './deviceFrame';

const proMax: FrameMetrics = {
  ios: true, standalone: true, screenWidth: 430, screenHeight: 932,
  innerWidth: 430, innerHeight: 932, insetTop: 59,
};

describe('viewportGap', () => {
  it('is zero when the page already reaches the bottom of the screen', () => {
    expect(viewportGap(proMax)).toBe(0);
  });
  it('finds the status-bar-sized gap of an iPhone home-screen app', () => {
    expect(viewportGap({ ...proMax, innerHeight: 873 })).toBe(59);
    expect(viewportGap({ ...proMax, screenWidth: 390, innerWidth: 390, screenHeight: 844, innerHeight: 797, insetTop: 47 })).toBe(47);
  });
  it('never shifts inside a browser tab, where the toolbar explains the difference', () => {
    expect(viewportGap({ ...proMax, standalone: false, innerHeight: 873 })).toBe(0);
  });
  it('never shifts when the page starts below the status bar', () => {
    expect(viewportGap({ ...proMax, insetTop: 0, innerHeight: 873 })).toBe(0);
  });
  it('ignores an open keyboard, landscape and split view', () => {
    expect(viewportGap({ ...proMax, innerHeight: 560 })).toBe(0);
    expect(viewportGap({ ...proMax, innerWidth: 932, innerHeight: 430 })).toBe(0);
    expect(viewportGap({ ...proMax, screenWidth: 1024, innerWidth: 507 })).toBe(0);
  });
  it('leaves Android alone', () => {
    expect(viewportGap({ ...proMax, ios: false, innerHeight: 873 })).toBe(0);
  });
});

describe('detectOs', () => {
  it('tells the platforms apart, including an iPad posing as a Mac', () => {
    expect(detectOs('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('ios');
    expect(detectOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
    expect(detectOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('other');
    expect(detectOs('Mozilla/5.0 (Linux; Android 15; Pixel 9)')).toBe('android');
  });
});
