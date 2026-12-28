'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import maplibregl from 'maplibre-gl';
import type * as GeoJSON from 'geojson';
import 'maplibre-gl/dist/maplibre-gl.css';
import { X, Layers, Navigation, Volume2, VolumeX, LocateFixed, Car, Footprints, Flag, Palette } from 'lucide-react';
import { Post } from '@/types';
import { tintDeep, paletteColor, spreadStacked, COLOR_PAINT_PROPS } from '@/lib/mapTheme';
import { CATEGORY_COLOR, CATEGORY_EMOJI } from '@/lib/categoryStyle';
import { pinToPost } from '@/lib/mapPins';
import { fetchFullPost, mapPins } from '@/lib/pinLoader';
import { postImageUrl } from '@/lib/imageUrl';
import { photoOf } from '@/lib/postPhoto';
import { getPosition, watchPosition, geolocationAvailable, type GeoWatch } from '@/lib/geolocate';

// ── Navigation themes ─────────────────────────────────────────────────────────
interface NavTheme {
  id: string;
  label: string;
  emoji: string;
  accent: string;
  gradient: string;
  route: string;
  routeGlow: string;
  routeWidth: number;
  square: boolean;
  user: string;
  // GPU raster paint values (MapLibre ranges), not CSS filter strings — a
  // canvas-wide CSS filter re-composites the whole surface every frame, which is
  // what made panning stutter. saturation/contrast are -1..1, hueRotate is
  // degrees, brightness is the raster brightness ceiling 0..1.
  saturation: number;
  contrast: number;
  hueRotate: number;
  brightness: number;
  pixelated: boolean;
  /** A whole-palette repaint of the ground layers (lib/mapTheme PALETTES). */
  palette?: string;
}

const NAV_THEMES: NavTheme[] = [
  { id: 'nova',      label: 'Nova',      emoji: '🟣', accent: '#8b5cf6', gradient: 'linear-gradient(135deg,#8b5cf6,#ec4899)', route: '#8b5cf6', routeGlow: '#c4b5fd', routeWidth: 6, square: false, user: '#3b82f6', saturation: 0,    contrast: 0.1,  hueRotate: 0,   brightness: 0.92, pixelated: false },
  { id: 'minecraft', label: 'Minecraft', emoji: '🟩', accent: '#5ab552', gradient: 'linear-gradient(135deg,#5ab552,#3b7a36)', route: '#e0261b', routeGlow: '#ff8a80', routeWidth: 8, square: true,  user: '#8b5a2b', saturation: 0.35, contrast: 0.15, hueRotate: 0,   brightness: 0.9,  pixelated: true, palette: 'minecraft' },
  { id: 'neon',      label: 'Cyberpunk', emoji: '🟦', accent: '#22d3ee', gradient: 'linear-gradient(135deg,#22d3ee,#d946ef)', route: '#22d3ee', routeGlow: '#f0abfc', routeWidth: 6, square: false, user: '#f0abfc', saturation: 0.7,  contrast: 0.1,  hueRotate: 150, brightness: 0.8,  pixelated: false },
  { id: 'candy',     label: 'Candy',     emoji: '🍬', accent: '#fb7185', gradient: 'linear-gradient(135deg,#fb7185,#f472b6)', route: '#fb7185', routeGlow: '#fbcfe8', routeWidth: 7, square: false, user: '#f472b6', saturation: 0.3,  contrast: 0,    hueRotate: -12, brightness: 0.94, pixelated: false },
];
const DEFAULT_THEME = NAV_THEMES[0];

// Pins are drawn by the GPU now, so this can be generous — the old cap of 80
// existed because each pin was a DOM node being repositioned every frame.
const PIN_LIMIT = 400;

// Where the round buttons start: clear of the notch, or a little off the edge.
const TOP_BAR = 'max(calc(env(safe-area-inset-top, 0px) + 6px), 14px)';

// OpenFreeMap vector tiles: free, no API key, no registration, commercial use
// allowed, and already allowed by the CSP. This used to be CARTO's raster
// Voyager tiles, but CARTO now serves every keyless request the same 2 KB
// "API KEY REQUIRED" placeholder image — the map would have shown that
// watermark everywhere even once it rendered. Vector tiles also stay sharp at
// every zoom and pixel density, and keep labels readable on rotation.
const MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';

// Layers this component adds itself — never re-coloured by the theme tint.
const OWN_LAYERS = new Set(['pins-circle', 'pins-emoji', 'route-glow', 'route-line', 'satellite-layer']);

// Esri satellite imagery overlaid on top of the street map (satellite mode).
const SATELLITE_TILES = ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'];

interface RouteStep {
  instruction: string;
  location: [number, number]; // [lng, lat]
  distance: number;
  announced?: boolean;
}

interface Props {
  posts: Post[];
  userLocation: { lat: number; lng: number } | null;
  initialTarget?: Post | null;
  onClose: () => void;
}

const toRad = (d: number) => (d * Math.PI) / 180;
function metresBetween(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371000;
  const dLat = toRad(bLat - aLat), dLng = toRad(bLng - aLng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function maneuverText(type: string, modifier: string, road: string): string {
  const onto = road ? ` onto ${road}` : '';
  switch (type) {
    case 'depart':       return `Head out${road ? ` on ${road}` : ''}`;
    case 'arrive':       return 'You have arrived at your destination';
    case 'turn':         return `Turn ${modifier || 'ahead'}${onto}`;
    case 'roundabout':
    case 'rotary':       return `Take the roundabout${onto}`;
    case 'merge':        return `Merge${onto}`;
    case 'fork':         return `Keep ${modifier || 'ahead'}${onto}`;
    case 'end of road':  return `Turn ${modifier || 'ahead'}${onto}`;
    case 'continue':     return `Continue${road ? ` on ${road}` : ' straight'}`;
    case 'new name':     return `Continue${road ? ` on ${road}` : ''}`;
    default:             return `${modifier ? `${modifier} ` : ''}${road ? `onto ${road}` : 'continue'}`.trim();
  }
}

// Request a GPS fix. maximumAge lets callers trade staleness for speed.
// Goes through @/lib/geolocate, so this is the real OS locator in the native
// app and `navigator.geolocation` in a browser — same contract either way.
async function getGPSPosition(timeoutMs = 7000, maximumAge = 0): Promise<{ lat: number; lng: number } | null> {
  const fix = await getPosition({ enableHighAccuracy: true, maximumAge, timeout: timeoutMs });
  return fix ? { lat: fix.lat, lng: fix.lng } : null;
}

export default function NavMap({ posts, userLocation, initialTarget, onClose }: Props) {
  const mapRef = useRef<maplibregl.Map | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Posts backing the GPU pin layer, indexed by the feature's `idx` property.
  const pinPostsRef = useRef<Post[]>([]);
  const unsubscribePinsRef = useRef<() => void>(() => {});
  const userMarkerRef = useRef<maplibregl.Marker | null>(null);
  const watchIdRef = useRef<GeoWatch | null>(null);
  const stepsRef = useRef<RouteStep[]>([]);
  const lastSpokenRef = useRef<string>('');
  const ttsVoiceRef = useRef<SpeechSynthesisVoice | null>(null);
  const satelliteLayerAddedRef = useRef(false);
  // The street style's own paint colours, captured once, so themes always
  // tint the originals instead of stacking on the previous theme.
  const basePaintRef = useRef<Map<string, Record<string, unknown>>>(new Map());
  // Resolves once the style and our pin layers are in place.
  const [ready] = useState(() => {
    let resolve = () => {};
    const promise = new Promise<void>(r => { resolve = r; });
    return { promise, resolve };
  });

  // Pre-fetch GPS immediately when the map mounts — runs in parallel with tile loading.
  const prefetchedGPSRef = useRef<Promise<{ lat: number; lng: number } | null> | null>(null);

  const [satellite, setSatellite] = useState(false);
  const [theme, setTheme] = useState<NavTheme>(DEFAULT_THEME);
  const [themePickerOpen, setThemePickerOpen] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const [profile, setProfile] = useState<'driving' | 'foot'>('driving');
  const [target, setTarget] = useState<Post | null>(initialTarget ?? null);
  const [routeInfo, setRouteInfo] = useState<{ km: number; min: number } | null>(null);
  const [steps, setSteps] = useState<RouteStep[]>([]);
  const [navigating, setNavigating] = useState(false);
  const [nextStep, setNextStep] = useState<string>('');
  const [routing, setRouting] = useState(false);
  const [routeError, setRouteError] = useState(false);
  // Style + pin layers are up; theme/satellite effects wait for this so they
  // never try to paint a layer that doesn't exist yet.
  const [mapReady, setMapReady] = useState(false);

  // A pin from the shared loader is only a title and a position; fetch the rest
  // of the post once it is chosen. The position stays the pin's own.
  const targetId = target && !target.image ? target.id : null;
  useEffect(() => {
    if (!targetId) return;
    let stale = false;
    void fetchFullPost(targetId).then(full => {
      if (stale || !full) return;
      setTarget(t => (t && t.id === targetId ? { ...full, location: { ...full.location!, ...t.location!, name: full.location?.name ?? t.location!.name } } : t));
    });
    return () => { stale = true; };
  }, [targetId]);

  // Restore saved theme
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = window.localStorage.getItem('nova_nav_theme');
    const found = NAV_THEMES.find(t => t.id === saved);
    if (found) setTheme(found);
  }, []);

  // Pre-select English TTS voice
  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const pickVoice = () => {
      const voices = window.speechSynthesis.getVoices();
      if (!voices.length) return;
      ttsVoiceRef.current =
        voices.find(v => v.lang === 'en-US' && v.localService) ??
        voices.find(v => v.lang === 'en-US') ??
        voices.find(v => v.lang.startsWith('en-GB')) ??
        voices.find(v => v.lang.startsWith('en')) ??
        voices[0];
    };
    pickVoice();
    window.speechSynthesis.addEventListener('voiceschanged', pickVoice);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', pickVoice);
  }, []);

  const pickTheme = useCallback((t: NavTheme) => {
    setTheme(t);
    setThemePickerOpen(false);
    try { window.localStorage.setItem('nova_nav_theme', t.id); } catch { /* private mode */ }
  }, []);

  const speak = useCallback((text: string) => {
    if (!voiceOn || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (text === lastSpokenRef.current) return;
    lastSpokenRef.current = text;
    try {
      // Strip road names from spoken text — local street names trigger language switching in TTS
      const spoken = text.replace(/ onto\s+\S.*$/i, '').replace(/ on\s+[A-ZÄÖÜÉÀÂ]\S.*$/i, '').trim() || text;
      const u = new SpeechSynthesisUtterance(spoken);
      u.rate = 1.05; u.pitch = 1; u.lang = 'en-US';
      if (ttsVoiceRef.current) u.voice = ttsVoiceRef.current;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } catch { /* TTS unavailable */ }
  }, [voiceOn]);

  // Place / update the blue user-location dot
  const setUserMarker = useCallback((lat: number, lng: number) => {
    const map = mapRef.current;
    if (!map) return;
    if (!userMarkerRef.current) {
      const el = document.createElement('div');
      el.style.cssText = `width:18px;height:18px;border-radius:${theme.square ? '3px' : '50%'};background:${theme.user};border:3px solid #fff;box-shadow:0 0 0 6px ${theme.user}40;`;
      userMarkerRef.current = new maplibregl.Marker({ element: el }).setLngLat([lng, lat]).addTo(map);
    } else {
      userMarkerRef.current.setLngLat([lng, lat]);
    }
  }, [theme]);

  // ── Init map ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    // Kick off GPS immediately — runs in parallel while map tiles load.
    // First try a cached fix (fast), then fall back to fresh fix inside buildRoute.
    prefetchedGPSRef.current = getGPSPosition(7000, 5000);
    const center: [number, number] = userLocation
      ? [userLocation.lng, userLocation.lat]
      : (posts[0]?.location ? [posts[0].location!.lng, posts[0].location!.lat] : [16.37, 48.21]);

    const map = new maplibregl.Map({
      container: containerRef.current,
      // Inline raster style: no external JSON to fetch — loads immediately.
      style: MAP_STYLE_URL,
      center,
      zoom: 13,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');
    // Under the buttons and the status line. At the bottom it sat on top of the
    // route card, covering part of Start.
    const corner = containerRef.current.querySelector<HTMLElement>('.maplibregl-ctrl-top-right');
    if (corner) corner.style.top = `calc(${TOP_BAR} + 100px)`;
    mapRef.current = map;

    // Keep the canvas matched to its box: rotating the phone, the browser
    // toolbar collapsing, or a split-screen resize all change it without a
    // window resize event on every platform.
    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => { if (mapRef.current === map) map.resize(); })
      : null;
    resizeObserver?.observe(containerRef.current);

    map.on('load', () => {
      // ── Pins as a GPU layer, not DOM markers ──────────────────────────────
      // Every maplibregl.Marker is a real DOM element that MapLibre must
      // reposition on EVERY frame of every pan and zoom. Eighty of them was the
      // single biggest reason this map felt sticky. A GeoJSON source drawn by
      // the GPU costs effectively nothing to move, so we can show every nearby
      // pin and still pan at full frame rate.
      //
      // The posts passed in come first; everything else we know about the area
      // on screen joins from the shared pin loader as the map moves.
      const loader = mapPins();
      const addEmoji = (emoji: string) => {
        // Emoji as GPU IMAGES, not text: SDF glyphs would draw them monochrome.
        // Each one is rasterised once into a small texture.
        const id = `emoji-${emoji}`;
        if (map.hasImage(id)) return;
        const size = 48;
        const cv = document.createElement('canvas');
        cv.width = cv.height = size;
        const ctx = cv.getContext('2d');
        if (!ctx) return;
        ctx.font = `${Math.round(size * 0.72)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(emoji, size / 2, size / 2 + 1);
        map.addImage(id, ctx.getImageData(0, 0, size, size), { pixelRatio: 3 });
      };
      const buildPins = (): GeoJSON.FeatureCollection => {
        const c = map.getCenter();
        const near = (lat: number, lng: number) => metresBetween(c.lat, c.lng, lat, lng);
        const own = posts.filter(p => p.location && Number.isFinite(p.location.lat) && Number.isFinite(p.location.lng));
        const ownIds = new Set(own.map(p => p.id));
        const others = loader.pins()
          .filter(p => !ownIds.has(p.id))
          .map(p => ({ p, d: near(p.lat, p.lng) }))
          .sort((x, y) => x.d - y.d)
          .slice(0, Math.max(0, PIN_LIMIT - own.length))
          .map(x => pinToPost(x.p));
        const shown = [...own, ...others];
        pinPostsRef.current = shown;
        const at = spreadStacked(shown.map(p => p.location!));
        return {
          type: 'FeatureCollection',
          features: shown.map((p, i) => {
            const emoji = CATEGORY_EMOJI[p.category] ?? '📍';
            addEmoji(emoji);
            return {
              type: 'Feature' as const,
              id: i,
              geometry: { type: 'Point' as const, coordinates: at[i] },
              properties: { idx: i, color: CATEGORY_COLOR[p.category] ?? '#8b5cf6', emoji },
            };
          }),
        };
      };
      const redraw = () => {
        if (mapRef.current !== map) return;
        (map.getSource('pins') as maplibregl.GeoJSONSource | undefined)?.setData(buildPins());
      };
      const loadHere = () => {
        const b = map.getBounds();
        void loader.loadView(
          { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }, map.getZoom());
      };
      map.addSource('pins', { type: 'geojson', data: buildPins() });
      map.addLayer({
        id: 'pins-circle',
        type: 'circle',
        source: 'pins',
        paint: {
          // Small enough zoomed out that a busy city centre doesn't become one blob.
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 2.5, 12, 4.5, 14, 8, 15, 11, 18, 15],
          'circle-color': ['get', 'color'],
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 0.75, 14, 1.5, 15, 2],
          'circle-stroke-color': '#ffffff',
          'circle-opacity': 0.95,
        },
      });
      // Only once pins are big enough to read one — below that they stay dots.
      map.addLayer({
        id: 'pins-emoji',
        type: 'symbol',
        source: 'pins',
        minzoom: 14,
        layout: {
          'icon-image': ['concat', 'emoji-', ['get', 'emoji']],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 14, 0.55, 15, 0.75, 18, 1],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      unsubscribePinsRef.current = loader.subscribe(redraw);
      // Only a real change of place needs a new selection of nearest pins — not
      // the small nudges of following someone as they walk.
      let drawnAt = map.getCenter();
      map.on('moveend', () => {
        loadHere();
        const c = map.getCenter();
        if (metresBetween(drawnAt.lat, drawnAt.lng, c.lat, c.lng) > 1500) { drawnAt = c; redraw(); }
      });
      loadHere();
      void loader.loadWorld();

      const openPin = (e: maplibregl.MapLayerMouseEvent) => {
        const idx = e.features?.[0]?.properties?.idx;
        const p = typeof idx === 'number' ? pinPostsRef.current[idx] : undefined;
        if (p) setTarget(p);
      };
      map.on('click', 'pins-circle', openPin);
      map.on('click', 'pins-emoji', openPin);
      for (const layer of ['pins-circle', 'pins-emoji']) {
        map.on('mouseenter', layer, () => { map.getCanvas().style.cursor = 'pointer'; });
        map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; });
      }

      // MapLibre opens the compact attribution expanded until the first pan,
      // and on a small phone that box covers the bottom route card. Start it
      // collapsed — the (i) button still shows the credits on tap.
      // (Same as MapLibre's own minimise-on-drag. Repeated once the map is idle,
      // because the credits — and with them the expanded box — can arrive late.)
      const collapseAttribution = () => containerRef.current
        ?.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show')
        ?.classList.remove('maplibregl-compact-show');
      collapseAttribution();
      map.once('idle', collapseAttribution);

      setMapReady(true);
      ready.resolve();
      if (initialTarget) setTarget(initialTarget);
    });

    return () => {
      resizeObserver?.disconnect();
      unsubscribePinsRef.current();
      watchIdRef.current?.clear();
      map.remove();
      mapRef.current = null;
      satelliteLayerAddedRef.current = false;
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Theme tint ─────────────────────────────────────────────────────────────
  // Never a CSS `filter` on the WebGL canvas: a canvas-wide filter makes the
  // compositor re-process the whole surface on EVERY frame, which is what made
  // panning stutter. Instead the theme re-colours the style itself — every
  // colour in the vector layers once per theme change (see lib/mapTheme), and
  // raster layers (hillshade, satellite) through their GPU paint properties.
  //
  // Gated on `mapReady`, not isStyleLoaded(): with vector tiles isStyleLoaded()
  // is also false whenever tiles are still streaming in, so a theme picked
  // mid-pan would silently have been skipped.
  useEffect(() => {
    const canvas = containerRef.current?.querySelector('canvas');
    if (canvas) {
      canvas.style.filter = '';
      canvas.style.imageRendering = theme.pixelated ? 'pixelated' : 'auto';
    }
    const map = mapRef.current;
    if (map && mapReady) {
      const layers = map.getStyle()?.layers ?? [];
      // Snapshot the style's own colours the first time, so every theme is
      // applied to the originals rather than compounding on the last theme.
      if (basePaintRef.current.size === 0) {
        for (const layer of layers) {
          if (OWN_LAYERS.has(layer.id)) continue;
          const props = COLOR_PAINT_PROPS[layer.type];
          if (!props) continue;
          const saved: Record<string, unknown> = {};
          for (const prop of props) {
            const value = map.getPaintProperty(layer.id, prop);
            if (value !== undefined) saved[prop] = value;
          }
          if (Object.keys(saved).length) basePaintRef.current.set(layer.id, saved);
        }
      }
      for (const [id, saved] of basePaintRef.current) {
        const layer = map.getLayer(id);
        if (!layer) continue;
        const block = paletteColor(theme.palette, id, layer.type);
        for (const [prop, value] of Object.entries(saved)) {
          try {
            map.setPaintProperty(id, prop, block ?? tintDeep(value, theme));
          } catch { /* a colour this style expresses in a form we don't tint — leave it */ }
        }
      }
      for (const layer of layers) {
        if (layer.type !== 'raster') continue;
        map.setPaintProperty(layer.id, 'raster-saturation', theme.saturation);
        map.setPaintProperty(layer.id, 'raster-contrast', theme.contrast);
        map.setPaintProperty(layer.id, 'raster-hue-rotate', theme.hueRotate);
        map.setPaintProperty(layer.id, 'raster-brightness-max', layer.id === 'satellite-layer' ? 1 : theme.brightness);
      }
      if (map.getLayer('route-line')) {
        map.setPaintProperty('route-line', 'line-color', theme.route);
        map.setPaintProperty('route-line', 'line-width', theme.routeWidth);
        map.setPaintProperty('route-glow', 'line-color', theme.routeGlow);
        map.setLayoutProperty('route-line', 'line-cap', theme.square ? 'square' : 'round');
        map.setLayoutProperty('route-line', 'line-join', theme.square ? 'miter' : 'round');
      }
    }
    if (userMarkerRef.current) {
      const el = userMarkerRef.current.getElement();
      el.style.background = theme.user;
      el.style.boxShadow = `0 0 0 6px ${theme.user}40`;
      el.style.borderRadius = theme.square ? '3px' : '50%';
    }
    // `mapReady` re-runs this once the style and layers exist, so a theme picked
    // before the map finished loading still gets applied.
  }, [theme, mapReady, satellite]);

  // Satellite toggle — Esri imagery slotted in directly above the street
  // style's LAST fill/line layer, so buildings, parks and roads don't paint
  // over the photo, while street and place names, the pins and the route stay
  // readable on top of it.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (satellite) {
      if (!satelliteLayerAddedRef.current) {
        if (!map.getSource('satellite')) {
          map.addSource('satellite', {
            type: 'raster', tiles: SATELLITE_TILES, tileSize: 256, maxzoom: 19,
            attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
          });
        }
        const layers = (map.getStyle()?.layers ?? []).filter(l => !OWN_LAYERS.has(l.id));
        let lastGround = -1;
        layers.forEach((l, i) => { if (l.type !== 'symbol') lastGround = i; });
        const above = layers[lastGround + 1]?.id
          ?? (map.getLayer('pins-circle') ? 'pins-circle' : undefined);
        map.addLayer({ id: 'satellite-layer', type: 'raster', source: 'satellite',
          paint: { 'raster-opacity': 1 } }, above);
        satelliteLayerAddedRef.current = true;
      } else {
        map.setLayoutProperty('satellite-layer', 'visibility', 'visible');
      }
    } else if (satelliteLayerAddedRef.current && map.getLayer('satellite-layer')) {
      map.setLayoutProperty('satellite-layer', 'visibility', 'none');
    }
  }, [satellite, mapReady]);

  // Show userLocation dot on initial render
  useEffect(() => {
    if (userLocation) setUserMarker(userLocation.lat, userLocation.lng);
  }, [userLocation, setUserMarker]);

  // Draw the route line on the map and populate step list
  const drawRoute = useCallback(async (origin: { lat: number; lng: number }, dest: Post): Promise<boolean> => {
    const map = mapRef.current;
    if (!map || !dest.location) return false;
    // Wait for our own layers to exist (the 'load' handler), not for
    // isStyleLoaded(): with vector tiles that stays false while tiles stream,
    // which held a route back until the whole viewport had finished loading.
    await ready.promise;
    if (mapRef.current !== map) return false;   // closed while we waited

    const routeUrl = (base: string) =>
      `${base}/route/v1/${profile}/${origin.lng},${origin.lat};${dest.location!.lng},${dest.location!.lat}?overview=full&geometries=geojson&steps=true`;

    let data: {
      routes?: {
        distance: number; duration: number; geometry: GeoJSON.LineString;
        legs: { steps: { maneuver: { location: [number, number]; type: string; modifier?: string }; name?: string; distance: number }[] }[];
      }[];
    } | null = null;

    const OSRM_BASES = [
      'https://router.project-osrm.org',
      'https://routing.openstreetmap.de/routed-car',
      'https://routing.openstreetmap.de/routed-foot',
    ];
    // Use foot endpoint for walking profile
    const bases = profile === 'foot'
      ? ['https://routing.openstreetmap.de/routed-foot', 'https://router.project-osrm.org']
      : ['https://router.project-osrm.org', 'https://routing.openstreetmap.de/routed-car'];

    for (const base of bases) {
      try {
        const res = await fetch(routeUrl(base), { signal: AbortSignal.timeout(12000) });
        if (res.ok) { data = await res.json(); break; }
      } catch { /* try next */ }
    }
    // Suppress unused variable lint error
    void OSRM_BASES;

    const route = data?.routes?.[0];
    if (!route) return false;

    const geo: GeoJSON.Feature = { type: 'Feature', properties: {}, geometry: route.geometry };
    try {
      const src = map.getSource('route') as maplibregl.GeoJSONSource | undefined;
      if (src) {
        src.setData(geo);
        if (map.getLayer('route-line')) {
          map.setPaintProperty('route-line', 'line-color', theme.route);
          map.setPaintProperty('route-line', 'line-width', theme.routeWidth);
        }
        if (map.getLayer('route-glow')) {
          map.setPaintProperty('route-glow', 'line-color', theme.routeGlow);
        }
      } else {
        map.addSource('route', { type: 'geojson', data: geo });
        map.addLayer({
          id: 'route-glow', type: 'line', source: 'route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': theme.routeGlow, 'line-width': theme.routeWidth * 2.5, 'line-opacity': 0.35 },
        });
        map.addLayer({
          id: 'route-line', type: 'line', source: 'route',
          layout: { 'line-join': theme.square ? 'miter' : 'round', 'line-cap': theme.square ? 'square' : 'round' },
          paint: { 'line-color': theme.route, 'line-width': theme.routeWidth, 'line-opacity': 0.95 },
        });
      }
    } catch (err) {
      console.error('[NavMap/drawRoute]', err);
      return false;
    }

    const allSteps: RouteStep[] = route.legs.flatMap(leg =>
      leg.steps.map(s => ({
        instruction: maneuverText(s.maneuver.type, s.maneuver.modifier ?? '', s.name ?? ''),
        location: s.maneuver.location,
        distance: s.distance,
      }))
    );
    stepsRef.current = allSteps;
    setSteps(allSteps);
    setRouteInfo({ km: Math.round(route.distance / 100) / 10, min: Math.round(route.duration / 60) });

    const coords = route.geometry.coordinates as [number, number][];
    const bounds = coords.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
    map.fitBounds(bounds, { padding: { top: 130, bottom: Math.round(map.getContainer().clientHeight * 0.45), left: 40, right: 40 }, maxZoom: 16, duration: 800 });
    return true;
  }, [profile, theme, ready]);

  // Build a route — ALWAYS get fresh GPS first so directions are from where you actually are
  const buildRoute = useCallback(async (dest: Post) => {
    setRouteError(false);
    setRouteInfo(null);
    setSteps([]);
    stepsRef.current = [];
    setRouting(true);
    setNextStep('Getting your location…');

    // Use pre-fetched GPS if available (kicked off when map mounted, in parallel
    // with tile loading), then fall back to a fresh fix, then to the city center.
    const gps = prefetchedGPSRef.current
      ? await prefetchedGPSRef.current
      : await getGPSPosition(7000, 0);
    // Clear the pre-fetched promise so subsequent route rebuilds get a fresh fix.
    prefetchedGPSRef.current = null;
    const origin = gps ?? userLocation;

    if (!origin) {
      setRouting(false);
      setNextStep('Enable device location to get directions.');
      setRouteError(true);
      return;
    }

    setUserMarker(origin.lat, origin.lng);
    setNextStep('Finding best route…');

    const ok = await drawRoute(origin, dest);
    setRouting(false);
    if (!ok) {
      setNextStep('Route unavailable — tap retry.');
      setRouteError(true);
    } else {
      setNextStep('');
    }
  }, [userLocation, setUserMarker, drawRoute]);

  // Route whenever target or transport profile changes
  // By place, not by object: filling in a pin's details must not plan it again.
  useEffect(() => {
    if (target) void buildRoute(target);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.id, target?.location?.lat, target?.location?.lng, profile]);

  // ── Live turn-by-turn guidance ────────────────────────────────────────────────
  const startGuidance = useCallback(() => {
    if (!geolocationAvailable() || !target) return;
    setNavigating(true);
    speak(`Starting navigation to ${target.caption.split('\n')[0].slice(0, 40)}. ${stepsRef.current[0]?.instruction ?? ''}`);
    watchIdRef.current = watchPosition(
      ({ lat, lng }) => {
        setUserMarker(lat, lng);
        const map = mapRef.current;
        if (map) map.easeTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 16), duration: 800 });

        const list = stepsRef.current;
        for (let i = 0; i < list.length; i++) {
          const st = list[i];
          if (st.announced) continue;
          const d = metresBetween(lat, lng, st.location[1], st.location[0]);
          setNextStep(`${st.instruction} · ${Math.round(d)} m`);
          if (d < 70) {
            speak(d < 25 ? st.instruction : `In ${Math.round(d / 10) * 10} meters, ${st.instruction.charAt(0).toLowerCase()}${st.instruction.slice(1)}`);
            st.announced = true;
          }
          break;
        }
        const dest = target.location;
        if (dest && metresBetween(lat, lng, dest.lat, dest.lng) < 30) {
          speak('You have arrived at your destination.');
          stopGuidance();
        }
      },
      () => { setNextStep('Location unavailable.'); },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 12000 },
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, speak, setUserMarker]);

  const stopGuidance = useCallback(() => {
    setNavigating(false);
    watchIdRef.current?.clear();
    watchIdRef.current = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  }, []);

  const recenter = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    void getPosition({ enableHighAccuracy: true, maximumAge: 5000 }).then(fix => {
      if (!fix) return;
      setUserMarker(fix.lat, fix.lng);
      map.easeTo({ center: [fix.lng, fix.lat], zoom: 15 });
    });
  }, [setUserMarker]);

  return (
    <div className="fixed inset-0 z-50" style={{ background: '#0a0a0f' }}>
      {/* Positioned with an INLINE style, never utility classes. MapLibre stamps
          .maplibregl-map { position: relative } onto this element, and its
          stylesheet is unlayered while Tailwind v4 utilities live in a cascade
          layer — unlayered CSS always wins, so "absolute inset-0" was silently
          overridden, the container collapsed to 0px tall and the whole map
          rendered black. Inline styles beat both. */}
      <div ref={containerRef} style={{ position: 'absolute', inset: 0 }} />

      {/* Top bar */}
      <div className="absolute top-0 left-0 right-0 flex items-center justify-between px-4 pb-3 pointer-events-none" style={{ paddingTop: TOP_BAR }}>
        <button onClick={onClose}
          className="pointer-events-auto w-10 h-10 rounded-full flex items-center justify-center"
          style={{ background: 'rgba(13,18,28,0.92)', border: '1px solid rgba(255,255,255,0.12)', color: '#fff' }}>
          <X size={18} />
        </button>
        <div className="flex gap-2 pointer-events-auto">
          <button onClick={() => setSatellite(s => !s)}
            className="px-3 h-10 rounded-full flex items-center gap-1.5 text-xs font-bold"
            style={{ background: satellite ? theme.gradient : 'rgba(13,18,28,0.92)', color: '#fff', border: '1px solid rgba(255,255,255,0.12)' }}>
            <Layers size={14} /> {satellite ? 'Satellite' : 'Map'}
          </button>
          <button onClick={() => setThemePickerOpen(o => !o)}
            className="w-10 h-10 rounded-full flex items-center justify-center"
            style={{ background: themePickerOpen ? theme.gradient : 'rgba(13,18,28,0.92)', border: '1px solid rgba(255,255,255,0.12)', color: '#fff' }}>
            <Palette size={16} />
          </button>
          <button onClick={recenter}
            className="w-10 h-10 rounded-full flex items-center justify-center"
            style={{ background: 'rgba(13,18,28,0.92)', border: '1px solid rgba(255,255,255,0.12)', color: '#fff' }}>
            <LocateFixed size={16} />
          </button>
        </div>
      </div>

      {/* Theme picker */}
      {themePickerOpen && (
        <div className="absolute right-3 z-10 pointer-events-auto rounded-2xl p-2 flex flex-col gap-1"
          style={{ top: `calc(${TOP_BAR} + 50px)`, background: 'rgba(13,18,28,0.97)', border: '1px solid #2a2a38', minWidth: 170 }}>
          <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-widest" style={{ color: '#888899' }}>Navigation theme</p>
          {NAV_THEMES.map(t => (
            <button key={t.id} onClick={() => pickTheme(t)}
              className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-sm font-semibold text-left"
              style={{ background: t.id === theme.id ? t.gradient : 'transparent', color: '#fff' }}>
              <span className="text-base">{t.emoji}</span>
              <span className="flex-1">{t.label}</span>
              {t.id === theme.id && <span className="text-xs">✓</span>}
            </button>
          ))}
        </div>
      )}

      {/* Live guidance banner */}
      {navigating && nextStep && (
        <div className="absolute left-3 right-3 rounded-2xl px-4 py-3 flex items-center gap-3"
          style={{ top: `calc(${TOP_BAR} + 50px)`, background: theme.gradient, boxShadow: `0 8px 24px ${theme.accent}66` }}>
          <Navigation size={20} color="#fff" />
          <span className="text-sm font-bold text-white flex-1">{nextStep}</span>
        </div>
      )}

      {/* Routing status when not yet navigating */}
      {!navigating && nextStep && (
        <div className="absolute left-3 right-3 rounded-2xl px-4 py-2.5 flex items-center gap-2"
          style={{ top: `calc(${TOP_BAR} + 50px)`, background: 'rgba(13,18,28,0.92)', border: '1px solid #2a2a38' }}>
          {routing && <span className="inline-block w-3 h-3 rounded-full border-2 border-t-transparent animate-spin flex-shrink-0" style={{ borderColor: `${theme.accent} transparent ${theme.accent} ${theme.accent}` }} />}
          <span className="text-xs font-semibold" style={{ color: routing ? '#a78bfa' : '#f87171' }}>{nextStep}</span>
        </div>
      )}

      {/* Bottom route card */}
      {target && (
        <div className="absolute bottom-0 left-0 right-0 p-3">
          <div className="rounded-2xl p-4" style={{ background: 'rgba(13,18,28,0.97)', border: '1px solid #2a2a38' }}>
            <div className="flex items-start gap-3 mb-3">
              {photoOf(target)
                ? <img key={photoOf(target)} src={postImageUrl(photoOf(target), 256)} alt="" className="w-12 h-12 rounded-xl object-cover flex-shrink-0" onError={e => { e.currentTarget.style.visibility = 'hidden'; }} />
                : <span className="w-12 h-12 rounded-xl flex-shrink-0 flex items-center justify-center text-xl" style={{ background: '#1a1a24' }}>{CATEGORY_EMOJI[target.category] ?? '📍'}</span>}
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-white truncate">{target.caption.split('\n')[0]}</p>
                {target.location?.name && (
                  <p className="text-xs truncate mt-0.5" style={{ color: '#9aa0b5' }}>📍 {target.location.name}</p>
                )}
                {routeInfo && (
                  <p className="text-xs font-semibold mt-0.5" style={{ color: theme.accent }}>
                    {routeInfo.km} km · ~{routeInfo.min} min {profile === 'driving' ? '🚗' : '🚶'}
                  </p>
                )}
                {!routeInfo && routing && (
                  <p className="text-xs font-semibold mt-0.5 flex items-center gap-1.5" style={{ color: '#9aa0b5' }}>
                    <span className="inline-block w-3 h-3 rounded-full border-2 border-t-transparent animate-spin" style={{ borderColor: `${theme.accent} transparent ${theme.accent} ${theme.accent}` }} />
                    Finding route…
                  </p>
                )}
                {!routeInfo && !routing && routeError && (
                  <p className="text-xs font-semibold mt-0.5" style={{ color: '#f87171' }}>Route unavailable — tap retry</p>
                )}
              </div>
              <button onClick={() => { stopGuidance(); setTarget(null); setRouteInfo(null); setSteps([]); stepsRef.current = []; }}
                style={{ color: '#555566' }}><X size={18} /></button>
            </div>

            <div className="flex items-center gap-2">
              <button onClick={() => setProfile('driving')} className="w-10 h-10 rounded-xl flex items-center justify-center"
                style={{ background: profile === 'driving' ? theme.accent : '#1a1a24', color: '#fff', border: '1px solid #2a2a38' }}>
                <Car size={16} />
              </button>
              <button onClick={() => setProfile('foot')} className="w-10 h-10 rounded-xl flex items-center justify-center"
                style={{ background: profile === 'foot' ? theme.accent : '#1a1a24', color: '#fff', border: '1px solid #2a2a38' }}>
                <Footprints size={16} />
              </button>
              <button onClick={() => setVoiceOn(v => !v)} className="w-10 h-10 rounded-xl flex items-center justify-center"
                style={{ background: voiceOn ? theme.accent : '#1a1a24', color: '#fff', border: '1px solid #2a2a38' }}>
                {voiceOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
              </button>
              {!navigating ? (
                routeError && !routeInfo ? (
                  <button onClick={() => target && void buildRoute(target)}
                    className="flex-1 h-10 rounded-xl flex items-center justify-center gap-2 text-sm font-bold text-white"
                    style={{ background: theme.gradient }}>
                    <Navigation size={16} /> Retry
                  </button>
                ) : (
                  <button onClick={startGuidance} disabled={!routeInfo}
                    className="flex-1 h-10 rounded-xl flex items-center justify-center gap-2 text-sm font-bold text-white"
                    style={{ background: routeInfo ? theme.gradient : '#2a2a38', opacity: routeInfo ? 1 : 0.6 }}>
                    <Navigation size={16} /> {routing ? 'Calculating…' : 'Start'}
                  </button>
                )
              ) : (
                <button onClick={stopGuidance}
                  className="flex-1 h-10 rounded-xl flex items-center justify-center gap-2 text-sm font-bold text-white"
                  style={{ background: '#ef4444' }}>
                  <Flag size={16} /> End
                </button>
              )}
            </div>

            {/* Open in native maps for quality voice navigation */}
            {target?.location && (
              <div className="flex gap-2 mt-2">
                <a
                  href={`https://www.google.com/maps/dir/?api=1&destination=${target.location.lat},${target.location.lng}&travelmode=${profile === 'foot' ? 'walking' : 'driving'}`}
                  target="_blank" rel="noopener noreferrer"
                  className="flex-1 h-9 rounded-xl flex items-center justify-center gap-1.5 text-xs font-bold text-white"
                  style={{ background: '#1a1a24', border: '1px solid #2a2a38' }}>
                  🗺️ Google Maps
                </a>
                <a
                  href={`https://maps.apple.com/?daddr=${target.location.lat},${target.location.lng}&dirflg=${profile === 'foot' ? 'w' : 'd'}`}
                  target="_blank" rel="noopener noreferrer"
                  className="flex-1 h-9 rounded-xl flex items-center justify-center gap-1.5 text-xs font-bold text-white"
                  style={{ background: '#1a1a24', border: '1px solid #2a2a38' }}>
                  🍎 Apple Maps
                </a>
              </div>
            )}

            {/* Step list preview */}
            {steps.length > 0 && !navigating && (
              <div className="mt-3 max-h-28 overflow-y-auto flex flex-col gap-1.5">
                {steps.slice(0, 6).map((s, i) => (
                  <div key={i} className="flex items-center gap-2 text-xs" style={{ color: '#aab' }}>
                    <span className="w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0"
                      style={{ background: '#1a1a24', color: '#a78bfa', fontSize: 10 }}>{i + 1}</span>
                    {s.instruction}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {!target && (
        <div className="absolute left-3 right-3 bottom-6 rounded-2xl px-4 py-3 text-center"
          style={{ background: 'rgba(13,18,28,0.92)', border: '1px solid #2a2a38' }}>
          <p className="text-sm font-semibold text-white">Tap any pin to get directions 🧭</p>
          <p className="text-xs mt-0.5" style={{ color: '#888899' }}>Turn-by-turn with voice · satellite view available</p>
        </div>
      )}
    </div>
  );
}
