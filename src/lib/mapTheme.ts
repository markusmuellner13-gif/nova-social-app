// Re-colours a MapLibre VECTOR style for the navigation themes.
//
// The nav map used to be CARTO raster tiles, tinted on the GPU with raster
// paint properties. CARTO now answers every keyless tile request with an
// "API KEY REQUIRED" placeholder image, so the map moved to OpenFreeMap's
// vector tiles (free, keyless, commercial use allowed). Vector layers have no
// raster-saturation / hue-rotate, so the same four knobs are applied here to
// every colour in the style instead — once per theme change, never per frame.

export interface ColorTint {
  /** -1..1, like raster-saturation */
  saturation: number;
  /** -1..1, like raster-contrast */
  contrast: number;
  /** degrees, like raster-hue-rotate */
  hueRotate: number;
  /** 0..1 lightness ceiling, like raster-brightness-max */
  brightness: number;
}

interface Hsla { h: number; s: number; l: number; a: number }

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

function rgbToHsl(r: number, g: number, b: number, a: number): Hsla {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l, a };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: h * 60, s, l, a };
}

/** Parse the CSS colour forms map styles use. Returns null for anything else. */
export function parseColor(input: string): Hsla | null {
  const c = input.trim().toLowerCase();
  let m = c.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    let hex = m[1];
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map(ch => ch + ch).join('');
    if (hex.length !== 6 && hex.length !== 8) return null;
    const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
    return rgbToHsl(n(0), n(2), n(4), hex.length === 8 ? n(6) / 255 : 1);
  }
  m = c.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return rgbToHsl(+m[1], +m[2], +m[3], a);
  }
  m = c.match(/^hsla?\(\s*([\d.-]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { h: +m[1], s: +m[2] / 100, l: +m[3] / 100, a };
  }
  return null;
}

/** Apply a theme tint to one colour string. Non-colours come back unchanged. */
export function tintColor(color: string, t: ColorTint): string {
  const c = parseColor(color);
  if (!c) return color;
  const h = (((c.h + t.hueRotate) % 360) + 360) % 360;
  const s = clamp01(c.s * (1 + t.saturation));
  const l = clamp01(((c.l - 0.5) * (1 + t.contrast) + 0.5) * t.brightness);
  const r = (n: number) => Math.round(n * 10) / 10;
  return `hsla(${r(h)}, ${r(s * 100)}%, ${r(l * 100)}%, ${Math.round(c.a * 1000) / 1000})`;
}

/**
 * Tint every colour inside a paint value, including the colour stops of
 * `interpolate` / `step` / `match` expressions. Only strings that parse as a
 * colour are touched, so property names and operators pass straight through.
 */
export function tintDeep<T>(value: T, t: ColorTint): T {
  if (typeof value === 'string') return tintColor(value, t) as unknown as T;
  if (Array.isArray(value)) return value.map(v => tintDeep(v, t)) as unknown as T;
  return value;
}

/** The paint properties that hold colours, per vector layer type. */
export const COLOR_PAINT_PROPS: Record<string, string[]> = {
  background: ['background-color'],
  fill: ['fill-color', 'fill-outline-color'],
  line: ['line-color'],
  'fill-extrusion': ['fill-extrusion-color'],
  symbol: ['text-color', 'text-halo-color', 'icon-color'],
  circle: ['circle-color', 'circle-stroke-color'],
};

// ── Whole-palette themes ─────────────────────────────────────────────────────
// A tint can shift a style's colours but can't make it read as a different
// world. A palette replaces the ground colours outright, matched on the
// OpenMapTiles layer ids every OpenFreeMap style shares. Labels keep the tint
// path so they stay legible. First match wins, so specific rules come first.

type PaletteRule = [RegExp, string];

const PALETTES: Record<string, PaletteRule[]> = {
  // Blocks: grass ground, oak-leaf woods, Minecraft water, stone buildings,
  // oak-plank streets edged in dark oak, cobblestone rail.
  minecraft: [
    [/^building-3d$/, '#7a7a7a'],
    [/^building/, '#8f8f8f'],
    [/water/, '#3f76e4'],
    [/rail/, '#5c5c5c'],
    [/casing/, '#5e4426'],
    [/^(road|bridge|tunnel)_(motorway|trunk)/, '#c9a46a'],
    [/^(road|bridge|tunnel)_/, '#b8945f'],
    [/^aeroway/, '#9c9c9c'],
    [/wood/, '#3d6b23'],
    [/sand/, '#dbd3a0'],
    [/ice/, '#a5c3f5'],
    [/^(park|landcover_grass|landuse_pitch|landuse_cemetery|landcover_wetland)/, '#5b8c32'],
    [/^boundary/, '#4a3520'],
    [/^(background|landuse_)/, '#79b956'],
  ],
  // The Explore globe: night-blue water, deep green land, and streets bright
  // enough to follow once you are down at town level. For OpenFreeMap's `dark`
  // style, whose own greys are nearly indistinguishable on a phone outdoors.
  globe: [
    [/^water/, '#10304f'],
    [/^building/, '#28402f'],
    [/^highway_motorway/, '#c98a3c'],
    [/^highway_major_casing/, '#24362c'],
    [/^highway_major/, '#93a08f'],
    [/^highway_minor/, '#5f7466'],
    [/^highway_path/, '#4d6354'],
    [/^railway.*dashline/, '#1b3325'],
    [/^railway/, '#5b6a63'],
    [/^aeroway/, '#3a4d49'],
    [/^(landcover_wood|landuse_park)/, '#1f4a2f'],
    [/^landcover_(ice|glacier)/, '#8fb3c9'],
    [/^landuse_residential/, '#223b2d'],
    [/^road_/, '#1b3325'],
    [/^boundary/, '#6f9a80'],
    [/^background/, '#1b3325'],
  ],
};

/** The palette colour for one ground layer, or undefined to fall back to the tint. */
export function paletteColor(palette: string | undefined, layerId: string, layerType: string): string | undefined {
  if (!palette || layerType === 'symbol') return undefined;
  const rules = PALETTES[palette];
  if (!rules) return undefined;
  for (const [re, color] of rules) if (re.test(layerId)) return color;
  return undefined;
}

// ── Stacked pins ─────────────────────────────────────────────────────────────
// Many crawled events only know their CITY, so they arrive carrying the city
// centre's coordinates — a dozen pins on one exact point, of which only the top
// one can ever be tapped. Pins that share a point are fanned out into a small
// ring around it so each is reachable. Display only: routing still goes to the
// post's own stored coordinates.

/** [lng, lat] display positions, one per input point, same order. */
export function fanOutStacked(points: { lat: number; lng: number }[]): [number, number][] {
  const groups = new Map<string, number[]>();
  points.forEach((p, i) => {
    const key = `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
    const g = groups.get(key);
    if (g) g.push(i); else groups.set(key, [i]);
  });
  const out: [number, number][] = points.map(p => [p.lng, p.lat]);
  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue;
    const { lat, lng } = points[idxs[0]];
    // Ring radius grows with the crowd so neighbours don't overlap, capped so
    // a big stack never wanders off into another neighbourhood.
    const radiusM = Math.min(160, 30 + idxs.length * 6);
    const dLat = radiusM / 111_320;
    const dLng = radiusM / (111_320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
    idxs.forEach((idx, k) => {
      const a = (2 * Math.PI * k) / idxs.length;
      out[idx] = [lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)];
    });
  }
  return out;
}

// ── The Explore globe's style ────────────────────────────────────────────────

interface StyleLayerLike { id: string; type: string; paint?: Record<string, unknown> }

/**
 * Recolour OpenFreeMap's `dark` style for the globe, before MapLibre ever sees
 * it — so the first frame already has the right colours and nothing is repainted.
 * Wood keeps no fill-pattern: a pattern would win over the colour.
 */
export function globeStyle<T extends { layers: StyleLayerLike[] }>(style: T): T {
  return {
    ...style,
    layers: style.layers.map(layer => {
      const paint = { ...(layer.paint ?? {}) };
      if (layer.type === 'symbol') {
        if (/^(place|highway_name|water_name)/.test(layer.id)) {
          paint['text-color'] = /^place_(country|city|town)/.test(layer.id) ? '#f1f5f9' : /^water/.test(layer.id) ? '#8fb7dd' : '#c3d0c8';
          paint['text-halo-color'] = 'rgba(6,16,24,0.85)';
          paint['text-halo-width'] = 1.3;
        }
        return { ...layer, paint };
      }
      const color = paletteColor('globe', layer.id, layer.type);
      if (color) {
        for (const prop of COLOR_PAINT_PROPS[layer.type] ?? []) {
          if (prop === `${layer.type}-color` || paint[prop] !== undefined) paint[prop] = color;
        }
        delete paint['fill-pattern'];
      }
      return { ...layer, paint };
    }),
  };
}

/**
 * Like fanOutStacked, for the crowds the globe shows: hundreds of events that
 * only know their city all sit on one point. A ring that size overlaps itself,
 * so big stacks fill a disc (sunflower spiral) with roughly even spacing.
 */
export function spreadStacked(points: { lat: number; lng: number }[]): [number, number][] {
  const out = fanOutStacked(points);
  const groups = new Map<string, number[]>();
  points.forEach((p, i) => {
    const key = `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
    const g = groups.get(key);
    if (g) g.push(i); else groups.set(key, [i]);
  });
  const GOLDEN = Math.PI * (3 - Math.sqrt(5));
  for (const idxs of groups.values()) {
    if (idxs.length <= 16) continue;
    const { lat, lng } = points[idxs[0]];
    // 26 m apart, tighter for the really big crowds so they stay within 450 m.
    const step = Math.min(26, 450 / Math.sqrt(idxs.length));
    const mPerLng = 111_320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    idxs.forEach((idx, k) => {
      const r = step * Math.sqrt(k + 0.5), a = k * GOLDEN;
      out[idx] = [lng + (r * Math.cos(a)) / mPerLng, lat + (r * Math.sin(a)) / 111_320];
    });
  }
  return out;
}
