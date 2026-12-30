import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { detectOs } from './deviceFrame';

describe('detectOs', () => {
  it('tells the platforms apart, including an iPad posing as a Mac', () => {
    expect(detectOs('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('ios');
    expect(detectOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
    expect(detectOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('other');
    expect(detectOs('Mozilla/5.0 (Linux; Android 15; Pixel 9)')).toBe('android');
  });
});

// iOS paints nothing below the viewport's edge, so anything that shifts the app
// frame past it hides the tab bar behind a black stripe (seen on an iPhone 11 Pro Max).
it('never moves the app frame below the viewport', () => {
  const css = readFileSync('src/app/globals.css', 'utf8');
  expect(css).not.toMatch(/\.app-frame\s*{[^}]*bottom\s*:/);
  expect(css).not.toContain('--nova-vgap');
});
