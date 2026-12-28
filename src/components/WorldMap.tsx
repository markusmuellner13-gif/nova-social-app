'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import maplibregl from 'maplibre-gl';
import type * as GeoJSON from 'geojson';
import 'maplibre-gl/dist/maplibre-gl.css';
import { motion, AnimatePresence } from 'framer-motion';
import { X, ExternalLink, Plus, Minus, Locate, Navigation, Globe2, Maximize2, Minimize2, Pause } from 'lucide-react';
import type { Post } from '@/types';
import { CATEGORY_COLOR, CATEGORY_EMOJI } from '@/lib/categoryStyle';
import { globeStyle, spreadStacked } from '@/lib/mapTheme';
import { pinToPost, type MapPin } from '@/lib/mapPins';
import { fetchFullPost, mapPins, type PinState } from '@/lib/pinLoader';
import { postImageUrl } from '@/lib/imageUrl';
import { photoOf } from '@/lib/postPhoto';
import { postTitle } from '@/lib/postTitle';
import { coverBackground } from '@/components/PostImage';
import { NAV_CLEARANCE } from '@/components/BottomNav';

// ─────────────────────────────────────────────────────────────────────────────
// The Explore globe: one continuous map from the whole planet down to single
// streets. It used to be an SVG globe that React re-projected country by country
// on every frame, had no pinch gesture and stopped at country level.
//
// Now everything that moves is drawn by the GPU: the ground is vector tiles, the
// pins are layers of one GeoJSON source. React only renders the buttons and the
// card, so a gesture causes no React work at all.
// ─────────────────────────────────────────────────────────────────────────────

interface Props {
  onPostOpen?: (post: Post) => void;
  /** The user's position: where the globe faces first and the locate button goes. */
  focus?: { lat: number; lng: number } | null;
  /** When provided, the card's Directions button opens the in-app navigation. */
  onNavigate?: (post: Post) => void;
}

const STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
const INLINE_HEIGHT = 'clamp(380px, 56svh, 560px)';
const MAX_ZOOM = 19;            // single buildings and footpaths
const CLUSTER_UNTIL = 15;
const SPIN_BELOW_ZOOM = 3.5;
const SPIN_DEG_PER_S = 5;
const LOCATE_ZOOM = 12.5;
const TAP_PX = 14;              // how far a finger may miss a pin

const PIN_LAYERS = ['ev-cluster', 'ev-pin'];
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

let stylePromise: Promise<maplibregl.StyleSpecification | string> | null = null;
function loadStyle() {
  return (stylePromise ??= fetch(STYLE_URL)
    .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
    .then(s => globeStyle(s as maplibregl.StyleSpecification & { layers: never[] }) as maplibregl.StyleSpecification)
    .catch(() => { stylePromise = null; return STYLE_URL; }));
}

/**
 * The zoom at which the whole planet just fits a box of this size. (The factor
 * is above 1 because the globe is seen in perspective, which shrinks it.)
 */
function planetZoom(el: HTMLElement, lat: number): number {
  const size = Math.min(el.clientWidth, el.clientHeight) || 360;
  return Math.log2((size * 1.16 * Math.PI * Math.max(0.35, Math.cos((lat * Math.PI) / 180))) / 512);
}

function addEmojiImage(map: maplibregl.Map, emoji: string) {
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
  ctx.fillText(emoji, size / 2, size / 2 + 2);
  map.addImage(id, ctx.getImageData(0, 0, size, size), { pixelRatio: 3 });
}

function addPinLayers(map: maplibregl.Map) {
  for (const emoji of new Set([...Object.values(CATEGORY_EMOJI), '📍'])) addEmojiImage(map, emoji);

  map.addSource('ev', {
    type: 'geojson', data: EMPTY,
    cluster: true, clusterRadius: 42, clusterMaxZoom: CLUSTER_UNTIL,
    // A bubble counts events, not pins: from far out one pin stands for many.
    clusterProperties: { n: ['+', ['get', 'w']] },
  });
  map.addSource('ev-selected', { type: 'geojson', data: EMPTY });
  map.addSource('me', { type: 'geojson', data: EMPTY });

  const n: maplibregl.ExpressionSpecification = ['get', 'n'];
  map.addLayer({
    id: 'ev-cluster', type: 'circle', source: 'ev', filter: ['has', 'point_count'],
    paint: {
      'circle-color': ['step', n, '#8b5cf6', 50, '#a855f7', 250, '#d946ef', 1000, '#ec4899'],
      'circle-radius': ['step', n, 13, 20, 16, 100, 19, 500, 23, 2000, 27],
      'circle-stroke-width': 5,
      'circle-stroke-color': 'rgba(196,160,255,0.28)',
    },
  });
  map.addLayer({
    id: 'ev-cluster-count', type: 'symbol', source: 'ev', filter: ['has', 'point_count'],
    layout: {
      'text-field': ['case', ['>=', n, 1000],
        ['concat', ['to-string', ['/', ['round', ['/', n, 100]], 10]], 'k'], ['to-string', n]],
      'text-font': ['Noto Sans Regular'],
      'text-size': 12,
      'text-allow-overlap': true, 'text-ignore-placement': true,
    },
    paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(255,255,255,0.35)', 'text-halo-width': 0.4 },
  });
  map.addLayer({
    id: 'ev-pin', type: 'circle', source: 'ev', filter: ['!', ['has', 'point_count']],
    paint: {
      'circle-color': ['get', 'color'],
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 5, 8, 9, 14, 13, 18, 16],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#ffffff',
    },
  });
  map.addLayer({
    id: 'ev-emoji', type: 'symbol', source: 'ev', filter: ['!', ['has', 'point_count']], minzoom: 6,
    layout: {
      'icon-image': ['concat', 'emoji-', ['get', 'emoji']],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 6, 0.6, 14, 0.9, 18, 1.1],
      'icon-allow-overlap': true, 'icon-ignore-placement': true,
    },
  });
  map.addLayer({
    id: 'ev-selected', type: 'circle', source: 'ev-selected',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 11, 8, 15, 14, 20, 18, 24],
      'circle-color': 'rgba(255,255,255,0.12)',
      'circle-stroke-width': 3,
      'circle-stroke-color': '#ffffff',
    },
  });
  map.addLayer({
    id: 'me-halo', type: 'circle', source: 'me',
    paint: { 'circle-radius': 15, 'circle-color': 'rgba(59,130,246,0.28)' },
  }, 'ev-cluster');
  map.addLayer({
    id: 'me-dot', type: 'circle', source: 'me',
    paint: { 'circle-radius': 6, 'circle-color': '#3b82f6', 'circle-stroke-width': 2.5, 'circle-stroke-color': '#ffffff' },
  }, 'ev-cluster');
}

const point = (lng: number, lat: number): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [lng, lat] } }],
});
const setPoints = (map: maplibregl.Map, id: string, data: GeoJSON.FeatureCollection) =>
  (map.getSource(id) as maplibregl.GeoJSONSource | undefined)?.setData(data);

export default function WorldMap({ onPostOpen, focus, onNavigate }: Props) {
  // The map lives in one element of its own, which is moved between its place in
  // the page and the full-screen layer. Moving it keeps the WebGL context, the
  // position and every loaded tile — going full screen is instant.
  const [stage] = useState(() => {
    const el = document.createElement('div');
    el.style.cssText = 'position:absolute;inset:0;';
    return el;
  });
  const inlineRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  const [wanted, setWanted] = useState(false);   // has been on screen at least once
  const [onScreen, setOnScreen] = useState(false);
  const [ready, setReady] = useState(false);
  const [broken, setBroken] = useState(false);
  const [full, setFull] = useState(false);
  const [spinning, setSpinning] = useState(true);
  const [farOut, setFarOut] = useState(true);
  const [pinState, setPinState] = useState<PinState>(() => mapPins().state);
  const [count, setCount] = useState(() => mapPins().count);
  const [places, setPlaces] = useState(() => mapPins().places);
  const [selected, setSelected] = useState<{ pin: MapPin; post: Post } | null>(null);

  const pinsById = useRef(new Map<string, { pin: MapPin; at: [number, number] }>());
  const touchedRef = useRef(false);              // the user has moved the map
  const focusRef = useRef(focus);
  useEffect(() => { focusRef.current = focus; }, [focus]);

  // ── Where the map element sits ──────────────────────────────────────────────
  useLayoutEffect(() => {
    const inline = inlineRef.current;
    if (!inline) return;
    const layer = full ? inline.closest<HTMLElement>('.tab-layer') : null;
    if (layer) {
      stage.style.cssText = `position:absolute;top:0;left:0;right:0;bottom:${NAV_CLEARANCE};z-index:29;background:#060c16;`;
      layer.appendChild(stage);
    } else {
      stage.style.cssText = 'position:absolute;inset:0;border-radius:16px;overflow:hidden;';
      inline.appendChild(stage);
    }
  }, [full, stage]);
  useEffect(() => () => stage.remove(), [stage]);

  // Tabs stay mounted in the background, so the map is only created once it is
  // actually looked at, and only spins while it is.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') { setWanted(true); setOnScreen(true); return; }
    const io = new IntersectionObserver(([entry]) => {
      setOnScreen(entry.isIntersecting);
      if (entry.isIntersecting) setWanted(true);
    });
    io.observe(stage);
    return () => io.disconnect();
  }, [stage]);

  // ── Create the map ──────────────────────────────────────────────────────────
  useEffect(() => {
    const container = canvasRef.current;
    if (!wanted || !container) return;
    let gone = false;
    let map: maplibregl.Map | null = null;
    let observer: ResizeObserver | null = null;
    let unsubscribe = () => {};

    void loadStyle().then(style => {
      if (gone) return;
      const start = focusRef.current ?? { lat: 30, lng: 12 };
      try {
        map = new maplibregl.Map({
          container, style,
          center: [start.lng, start.lat],
          zoom: planetZoom(container, start.lat),
          minZoom: -1, maxZoom: MAX_ZOOM,
          // Above 2× the extra pixels are invisible but cost a third of the
          // frame time on a 3× phone.
          pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
          fadeDuration: 150,
          dragRotate: false, pitchWithRotate: false, touchPitch: false,
          attributionControl: { compact: true },
        });
      } catch {
        setBroken(true);   // no WebGL on this device
        return;
      }
      const m = map;
      mapRef.current = m;
      // Pinch zooms; it doesn't also twist the map.
      m.touchZoomRotate.disableRotation();
      m.keyboard.disableRotation();

      observer = new ResizeObserver(() => m.resize());
      observer.observe(container);

      // MapLibre opens the credits expanded, over half a phone-sized map. The (i)
      // still shows them. They unfold again whenever a source adds its text, so
      // this repeats until the map has settled.
      const foldCredits = () => container.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show')
        ?.classList.remove('maplibregl-compact-show');
      m.on('render', foldCredits);
      m.once('idle', () => { foldCredits(); m.off('render', foldCredits); });

      m.on('style.load', () => {
        m.setProjection({ type: 'globe' });
        m.setSky({
          'sky-color': '#060c16', 'horizon-color': '#4b83c4',
          'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.75, 4, 0.5, 6, 0],
        });
      });

      m.on('load', () => {
        if (gone) return;
        addPinLayers(m);
        const loader = mapPins();

        const draw = () => {
          const pins = loader.pins();
          const at = spreadStacked(pins);
          pinsById.current = new Map(pins.map((pin, i) => [pin.id, { pin, at: at[i] }]));
          setPoints(m, 'ev', {
            type: 'FeatureCollection',
            features: pins.map((p, i) => ({
              type: 'Feature',
              geometry: { type: 'Point', coordinates: at[i] },
              properties: {
                id: p.id, w: p.weight,
                color: CATEGORY_COLOR[p.category] ?? '#8b5cf6',
                emoji: CATEGORY_EMOJI[p.category] ?? '📍',
              },
            })),
          });
        };
        const loadHere = () => {
          const b = m.getBounds();
          void loader.loadView(
            { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }, m.getZoom());
        };
        unsubscribe = loader.subscribe(() => {
          setPinState(loader.state);
          setCount(loader.count); setPlaces(loader.places);
          draw();
        });
        setPinState(loader.state);
        setCount(loader.count); setPlaces(loader.places);
        draw();
        void loader.loadWorld();
        m.on('moveend', e => {
          setFarOut(m.getZoom() < SPIN_BELOW_ZOOM);
          // The idle spin "ends" a move every frame; it never needs tiles.
          if (!(e as { spin?: boolean }).spin) loadHere();
        });
        setReady(true);
      });

      const stopSpin = () => { touchedRef.current = true; setSpinning(false); };
      m.on('mousedown', stopSpin);
      m.on('touchstart', stopSpin);
      m.on('wheel', stopSpin);

      m.on('click', async e => {
        if (!m.getLayer('ev-pin')) return;
        const { x, y } = e.point;
        const hits = m.queryRenderedFeatures(
          [[x - TAP_PX, y - TAP_PX], [x + TAP_PX, y + TAP_PX]], { layers: PIN_LAYERS });
        let best: (typeof hits)[number] | null = null;
        let bestD = Infinity;
        for (const h of hits) {
          const p = m.project((h.geometry as GeoJSON.Point).coordinates as [number, number]);
          const d = Math.hypot(p.x - x, p.y - y);
          if (d < bestD) { bestD = d; best = h; }
        }
        if (!best) { setSelected(null); return; }
        const center = (best.geometry as GeoJSON.Point).coordinates as [number, number];
        if (best.properties.point_count) {
          setSelected(null);
          const source = m.getSource('ev') as maplibregl.GeoJSONSource;
          const target = await source.getClusterExpansionZoom(best.properties.cluster_id).catch(() => m.getZoom() + 2);
          // At least one real step, so a tap always visibly does something.
          m.easeTo({ center, zoom: Math.min(MAX_ZOOM, Math.max(target + 0.2, m.getZoom() + 1.2)), duration: 650 });
          return;
        }
        const hit = pinsById.current.get(String(best.properties.id));
        if (hit) setSelected({ pin: hit.pin, post: pinToPost(hit.pin) });
      });
      m.on('mousemove', e => {
        if (!m.getLayer('ev-pin')) return;
        m.getCanvas().style.cursor = m.queryRenderedFeatures(e.point, { layers: PIN_LAYERS }).length ? 'pointer' : '';
      });
    });

    return () => {
      gone = true;
      unsubscribe();
      observer?.disconnect();
      mapRef.current = null;
      map?.remove();
      setReady(false);
    };
  }, [wanted]);

  // ── The user's own dot, and facing their part of the world ──────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    setPoints(map, 'me', focus ? point(focus.lng, focus.lat) : EMPTY);
    if (focus && !touchedRef.current) {
      map.jumpTo({ center: [focus.lng, focus.lat], zoom: planetZoom(map.getContainer(), focus.lat) });
    }
  }, [ready, focus]);

  // ── Idle spin ───────────────────────────────────────────────────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !spinning || !onScreen || selected || !farOut) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = now - last;
      // 30 a second is plenty for a slow turn and halves the battery cost.
      if (dt >= 32) {
        last = now;
        const c = map.getCenter();
        map.jumpTo({ center: [c.lng + (SPIN_DEG_PER_S * Math.min(dt, 100)) / 1000, c.lat] }, { spin: true });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [ready, spinning, onScreen, selected, farOut]);

  // ── The tapped pin: ring on the map, full post into the card ────────────────
  const selectedId = selected?.pin.id;
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const at = selectedId ? pinsById.current.get(selectedId)?.at : undefined;
    setPoints(map, 'ev-selected', at ? point(at[0], at[1]) : EMPTY);
    if (!selectedId) return;
    let stale = false;
    void fetchFullPost(selectedId).then(post => {
      if (stale || !post) return;
      setSelected(s => (s && s.pin.id === selectedId ? { ...s, post } : s));
    });
    return () => { stale = true; };
  }, [ready, selectedId]);

  // ── Full screen: Escape and the phone's Back leave it ───────────────────────
  const ownsEntry = useRef(false);
  const openFull = useCallback(() => {
    setFull(true);
    try {
      window.history.pushState({ ...(window.history.state ?? {}), novaPanel: 'world-map' }, '');
      ownsEntry.current = true;
    } catch { /* history unavailable — the button still works */ }
  }, []);
  const closeFull = useCallback(() => {
    setFull(false);
    if (!ownsEntry.current) return;
    ownsEntry.current = false;
    try { window.history.back(); } catch { /* ignore */ }
  }, []);
  useEffect(() => {
    if (!full) return;
    const onPop = (e: PopStateEvent) => {
      // Something opened on top of the map (a post) was closed, and the history is
      // back at the map's own entry: the map stays.
      if ((e.state as { novaPanel?: string } | null)?.novaPanel === 'world-map') return;
      if (ownsEntry.current) { ownsEntry.current = false; setFull(false); }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeFull(); };
    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('popstate', onPop); window.removeEventListener('keydown', onKey); };
  }, [full, closeFull]);

  // ── Buttons ─────────────────────────────────────────────────────────────────
  const zoomBy = (d: number) => {
    const map = mapRef.current;
    if (!map) return;
    touchedRef.current = true;
    setSpinning(false);
    map.easeTo({ zoom: map.getZoom() + d, duration: 300 });
  };
  const goToMe = () => {
    const map = mapRef.current;
    if (!map || !focus) return;
    touchedRef.current = true;
    setSpinning(false);
    map.flyTo({ center: [focus.lng, focus.lat], zoom: LOCATE_ZOOM, duration: 2200 });
  };
  const wholeWorld = () => {
    const map = mapRef.current;
    if (!map) return;
    if (farOut) { setSpinning(s => !s); return; }
    setSelected(null);
    const c = map.getCenter();
    map.flyTo({ center: c, zoom: planetZoom(map.getContainer(), c.lat), duration: 1600 });
  };

  function openDirections(p: Post) {
    if (onNavigate) { onNavigate(p); return; }
    window.open(
      `https://www.google.com/maps/dir/?api=1&destination=${p.location!.lat},${p.location!.lng}`,
      '_blank', 'noopener,noreferrer');
  }

  const buttons = [
    { icon: full ? <Minimize2 size={15} /> : <Maximize2 size={15} />, fn: full ? closeFull : openFull, label: full ? 'Leave full screen' : 'Full screen', show: true },
    { icon: <Plus size={16} />, fn: () => zoomBy(1.5), label: 'Zoom in', show: true },
    { icon: <Minus size={16} />, fn: () => zoomBy(-1.5), label: 'Zoom out', show: true },
    { icon: <Locate size={15} />, fn: goToMe, label: 'My location', show: !!focus },
    { icon: farOut && spinning ? <Pause size={15} /> : <Globe2 size={15} />, fn: wholeWorld, label: farOut ? (spinning ? 'Stop spinning' : 'Spin the globe') : 'Whole world', show: true },
  ].filter(b => b.show);

  const color = selected ? CATEGORY_COLOR[selected.pin.category] ?? '#8b5cf6' : '#8b5cf6';
  const title = selected ? postTitle(selected.post) : '';
  const place = selected ? [selected.post.eventVenue || selected.post.location?.name, selected.post.eventDate].filter(Boolean).join(' · ') : '';
  // The tab area already starts below the status bar / notch.
  const top = 12;

  return (
    <div ref={inlineRef} data-world-map className="relative w-full" style={{ height: INLINE_HEIGHT }}>
      {createPortal(
        <div
          className="select-none"
          style={{ position: 'absolute', inset: 0, background: 'radial-gradient(ellipse at 50% 45%, #0d2038 0%, #050a13 78%)' }}
        >
          {/* Inline styles, not utility classes: MapLibre's own stylesheet is
              unlayered and would override Tailwind here (see NavMap). */}
          <div ref={canvasRef} style={{ position: 'absolute', inset: 0 }} />

          <div className="absolute left-3 px-2.5 py-1 rounded-full text-xs font-semibold pointer-events-none"
            style={{ top, background: 'rgba(24,16,44,0.88)', color: '#c4b5fd', border: '1px solid rgba(139,92,246,0.35)' }}>
            {broken ? '🌍 This device can’t show the map'
              : pinState === 'ready' ? `🌍 ${count.toLocaleString('en-US')} live events${places >= 1000 ? ` · ${(Math.floor(places / 1000) * 1000).toLocaleString('en-US')}+ places` : ''}`
              : pinState === 'loading' ? '🌍 Loading live events…'
              : '🌍 Live map unavailable right now'}
          </div>

          <div className="absolute right-3 flex flex-col gap-1.5" style={{ top }}>
            {buttons.map(b => (
              <button key={b.label} onClick={b.fn} aria-label={b.label} title={b.label}
                className="w-10 h-10 rounded-xl flex items-center justify-center"
                style={{ background: 'rgba(10,16,28,0.92)', border: '1px solid rgba(255,255,255,0.12)', color: '#fff' }}>
                {b.icon}
              </button>
            ))}
          </div>

          {!selected && !broken && farOut && (
            <div className="absolute bottom-3 left-3 text-xs font-medium pointer-events-none"
              style={{ color: 'rgba(255,255,255,0.62)', textShadow: '0 1px 3px rgba(0,0,0,0.8)' }}>
              Pinch or scroll to zoom · tap a pin
            </div>
          )}

          <AnimatePresence>
            {selected && (
              <motion.div
                key="card"
                initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 16 }}
                transition={{ duration: 0.18 }}
                className="absolute bottom-3 left-3 right-3 rounded-2xl p-3"
                style={{ zIndex: 3, background: '#0d121c', border: `1px solid ${color}66`, boxShadow: '0 10px 30px rgba(0,0,0,0.5)' }}
              >
                <div className="flex gap-3">
                  <div className="w-16 h-16 rounded-xl overflow-hidden flex-shrink-0 flex items-center justify-center text-2xl"
                    style={{ background: coverBackground(title) }}>
                    {photoOf(selected.post)
                      ? <img key={photoOf(selected.post)} src={postImageUrl(photoOf(selected.post), 256)} alt="" className="w-full h-full object-cover" onError={e => { e.currentTarget.style.visibility = 'hidden'; }} />
                      : CATEGORY_EMOJI[selected.pin.category] ?? '📍'}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-white line-clamp-2">{title}</p>
                    {place && <p className="text-xs truncate mt-0.5" style={{ color: '#9aa0b5' }}>📍 {place}</p>}
                  </div>
                  <button onClick={() => setSelected(null)} aria-label="Close"
                    className="w-9 h-9 -mt-1 -mr-1 flex items-center justify-center flex-shrink-0" style={{ color: '#9aa0b5' }}>
                    <X size={16} />
                  </button>
                </div>
                <div className="flex gap-2 mt-2.5">
                  <button onClick={() => openDirections(selected.post)}
                    className="flex-1 py-2 rounded-xl text-xs font-bold text-white flex items-center justify-center gap-1.5"
                    style={{ background: 'linear-gradient(135deg, #8b5cf6, #ec4899)' }}>
                    <Navigation size={12} /> Directions
                  </button>
                  {onPostOpen && (
                    <button onClick={() => onPostOpen(selected.post)}
                      className="flex-1 py-2 rounded-xl text-xs font-bold"
                      style={{ background: '#1a1a24', color: '#c4b5fd', border: '1px solid #2a2a38' }}>
                      Open
                    </button>
                  )}
                  {selected.post.eventUrl && (
                    <a href={selected.post.eventUrl} target="_blank" rel="noopener noreferrer"
                      className="flex-1 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5"
                      style={{ background: '#1a1a24', color: '#a78bfa', border: '1px solid #2a2a38' }}>
                      <ExternalLink size={11} /> Info
                    </a>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>,
        stage,
      )}
    </div>
  );
}
