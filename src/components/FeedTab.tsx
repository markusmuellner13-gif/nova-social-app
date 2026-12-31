'use client';

import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Compass, Sparkles, RefreshCw, ChevronDown, MapPin, Loader2, SlidersHorizontal, Bell, X, Store, LocateFixed } from 'lucide-react';
import { NOVA_AI_USER } from '@/data/appDefaults';
import { NAV_CLEARANCE } from './BottomNav';
import { Category, Post } from '@/types';
import { getTopCategories } from '@/lib/aiEngine';
import { parseMinPrice } from './Post';
import { useApp } from '@/context/AppContext';
import { useAIFeed } from '@/hooks/useAIFeed';
import { initBrain, rankPosts, setBrainContext, flushBrain } from '@/lib/brain/client';
import { hasRealPhoto } from '@/lib/brain/features';
import { chooseNudge, loadNudgeMemory, saveNudgeMemory, rememberNudge } from '@/lib/inAppNudge';
import { postTitle } from '@/lib/postTitle';
import { photoOf, photosFirst } from '@/lib/postPhoto';
import { canHaveSnow, isSnowSeason } from '@/lib/season';
import { splitLocal, relabelInTown } from '@/lib/localFirst';
import { apiUrl } from '@/lib/apiBase';
import PostComponent from './Post';
import { useLanguage } from '@/context/LanguageContext';
import AdSlot from './AdSlot';
import FeedSkeleton from './FeedSkeleton';
import TrendingRail from './TrendingRail';
import { openHostedPage, canShowBusinessPortal } from '@/lib/openExternal';

// Ad placement: every AD_EVERY posts starting at AD_START
const AD_START = 3;
const AD_EVERY = 5;

type MainTab = 'discover' | 'events' | 'sightseeing' | 'sport' | 'partners';

// Labels are set dynamically via t.feed in the render

const DISCOVER_CHIP_CATS: { emoji: string; catKey: string; cat: Category }[] = [
  { emoji: '🍽️', catKey: 'restaurants', cat: 'restaurants' },
  { emoji: '🏨',  catKey: 'hotels',      cat: 'hotels'    },
  { emoji: '🚲',  catKey: 'rentals',     cat: 'rentals'   },
  { emoji: '✈️',  catKey: 'travel',      cat: 'travel'    },
  { emoji: '🍕',  catKey: 'food',        cat: 'food'      },
  { emoji: '🎨',  catKey: 'art',         cat: 'art'       },
  { emoji: '💪',  catKey: 'fitness',     cat: 'fitness'   },
  { emoji: '🌿',  catKey: 'lifestyle',   cat: 'lifestyle' },
  { emoji: '🏞️', catKey: 'outdoors',    cat: 'outdoors'  },
  { emoji: '🎵',  catKey: 'music',       cat: 'music'     },
  { emoji: '🛍️', catKey: 'shops',       cat: 'shops'     },
  { emoji: '🎭',  catKey: 'venues',      cat: 'venues'    },
  { emoji: '🤝',  catKey: 'community',   cat: 'community' },
  { emoji: '💻',  catKey: 'tech',        cat: 'tech'      },
  { emoji: '🐾',  catKey: 'pets',        cat: 'pets'      },
  { emoji: '👗',  catKey: 'fashion',     cat: 'fashion'   },
];
const SNOW_CHIP = { emoji: '⛷️', catKey: 'snow', cat: 'snow' as Category };

const PARTNER_CHIP_CATS: { emoji: string; label: string; cat: Category | null }[] = [
  { emoji: '✨',  label: 'All',           cat: null          },
  { emoji: '🍽️', label: 'Dining',        cat: 'food'        },
  { emoji: '🍸',  label: 'Bars',          cat: 'venues'      },
  { emoji: '🌊',  label: 'Water Sports',  cat: 'sports'      },
  { emoji: '🐾',  label: 'Pets',          cat: 'pets'        },
  { emoji: '💆',  label: 'Wellness',      cat: 'lifestyle'   },
  { emoji: '🏨',  label: 'Stays',         cat: 'travel'      },
  { emoji: '🗺️', label: 'Experiences',   cat: 'sightseeing' },
];

type DateFilter  = 'all' | 'today' | 'weekend' | 'week' | 'month';
type PriceFilter = 'all' | 'free' | 'u20' | 'u50';

const DATE_FILTER_IDS: DateFilter[]  = ['all', 'today', 'weekend', 'week', 'month'];
const PRICE_FILTER_IDS: PriceFilter[] = ['all', 'free', 'u20', 'u50'];

function applyEventFilters(posts: Post[], dateFilter: DateFilter, priceFilter: PriceFilter): Post[] {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return posts.filter(p => {
    if (dateFilter !== 'all' && p.eventDateRaw) {
      const ev = new Date(p.eventDateRaw);
      const days = Math.floor((ev.getTime() - today.getTime()) / 86_400_000);
      if (dateFilter === 'today'   && days !== 0) return false;
      if (dateFilter === 'weekend' && (days > 7 || (ev.getDay() !== 0 && ev.getDay() !== 6))) return false;
      if (dateFilter === 'week'    && days > 7)  return false;
      if (dateFilter === 'month'   && days > 30) return false;
    }
    if (priceFilter !== 'all' && p.price) {
      const min = parseMinPrice(p.price);
      if (priceFilter === 'free' && min > 0)  return false;
      if (priceFilter === 'u20'  && min >= 20) return false;
      if (priceFilter === 'u50'  && min >= 50) return false;
    }
    return true;
  });
}

function adIndex(i: number): boolean {
  return i >= AD_START && (i - AD_START) % AD_EVERY === 0;
}

// A small time-aware greeting so the feed feels live and personal — pairs with
// the AI's time-of-day ranking (mornings lean food/active, evenings lean
// nightlife/events).
function greeting(hour = new Date().getHours()): { emoji: string; text: string } {
  if (hour >= 5  && hour < 11) return { emoji: '☀️', text: 'Good morning' };
  if (hour >= 11 && hour < 17) return { emoji: '🌤️', text: 'Good afternoon' };
  if (hour >= 17 && hour < 22) return { emoji: '🌆', text: 'Good evening' };
  return { emoji: '🌙', text: 'Up late' };
}

function sortByEventDate(posts: Post[]): Post[] {
  return [...posts].sort((a, b) => {
    const aDate = a.eventDateRaw ? new Date(a.eventDateRaw).getTime() : a.timestamp;
    const bDate = b.eventDateRaw ? new Date(b.eventDateRaw).getTime() : b.timestamp;
    // On the same day, what there is a photo of comes first.
    return aDate - bDate || Number(!photoOf(a)) - Number(!photoOf(b));
  });
}

interface Props {
  onOpenLocationPrompt: () => void;
  onOpenCityExplorer: () => void;
  onOpenNotifications: () => void;
  // True while the device is still resolving GPS/cached location. The very
  // first feed fetch waits for this to clear so it never fires with no
  // location and falls back to an IP-guessed (or hardcoded-default) city
  // when the user's real location was about to arrive a moment later.
  locationLoading: boolean;
  /** Showing the last known place; the phone would ask again if we followed it. */
  locationPaused: boolean;
  onUpdateLocation: () => Promise<boolean>;
}

export default function FeedTab({ onOpenLocationPrompt, onOpenCityExplorer, onOpenNotifications, locationLoading, locationPaused, onUpdateLocation }: Props) {
  const { state, unreadCount, learnCategory, addNotification } = useApp();
  const { t, locale } = useLanguage();
  const { preferences, aiProfile } = state;
  const location = state.location;

  const scrollRef = useRef<HTMLDivElement>(null);
  const atTop = useCallback(() => (scrollRef.current?.scrollTop ?? 0) < 200, []);
  const { posts: aiPosts, loading: aiLoading, hasMore: aiHasMore, fetchMore, reset: resetAI, emptyReason } = useAIFeed(location, atTop);

  const [activeMainTab, setActiveMainTab] = useState<MainTab>('discover');
  const [activeChipCategory, setActiveChipCategory] = useState<Category | null>(null);
  const [sortMode, setSortMode] = useState<'for_you' | 'recent'>('for_you');
  // Bumped once the shared model has been fetched, so the first "For You" render
  // after the weights arrive re-ranks with them.
  const [brainTick, setBrainTick] = useState(0);
  const [dateFilter,  setDateFilter]  = useState<DateFilter>('all');
  const [priceFilter, setPriceFilter] = useState<PriceFilter>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  // Real PAID partner posts for the user's city (from /api/sponsored). The
  // partners tab only ever shows these — no invented demo businesses.
  const [sponsoredPosts, setSponsoredPosts] = useState<Post[]>([]);
  const [sponsoredLoading, setSponsoredLoading] = useState(false);
  const [partnerCatFilter, setPartnerCatFilter] = useState<Category | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationBannerDismissed, setLocationBannerDismissed] = useState(false);
  const [touchStart, setTouchStart] = useState<number | null>(null);
  const [pullDistance, setPullDistance] = useState(0);
  const initialFetchDone = useRef(false);
  // What the last load was for, so mounting doesn't start the same one twice.
  const loadedForRef = useRef('');
  const adCounter = useRef(0);
  // Use a ref for raw scroll position to avoid re-rendering on every scroll
  // event; only setState when crossing the scroll-to-top visibility threshold.
  const scrollYRef = useRef(0);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const prevScrollYRef = useRef(0);

  // Derived AI category from active main tab
  const aiCategory = useMemo((): string | undefined => {
    if (activeMainTab === 'events')      return 'events';
    if (activeMainTab === 'sightseeing') return 'sightseeing';
    if (activeMainTab === 'sport')       return 'sports';
    if (activeMainTab === 'discover')    return activeChipCategory ?? 'discover';
    return undefined;
  }, [activeMainTab, activeChipCategory]);

  // Initial fetch — held back while the device is still resolving location so
  // it never fires location-less (server falls back to IP-geo, or a hardcoded
  // default when even that is unavailable) a moment before the user's real
  // GPS city arrives. Once location finishes resolving (granted, denied, or
  // no permission at all), fire immediately with whatever we now know.
  useEffect(() => {
    if (initialFetchDone.current || locationLoading) return;
    initialFetchDone.current = true;
    loadedForRef.current = `${location?.city}|${aiCategory}`;
    void fetchMore(aiCategory);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationLoading]);

  // ── Nova Brain ────────────────────────────────────────────────────────────
  // Pull the shared ranking weights once per session and hand the brain what the
  // app already knows about this user's tastes. Everything below is fail-soft:
  // if the model never arrives, the feed keeps the server's ordering.
  useEffect(() => {
    void initBrain().then(() => setBrainTick(t => t + 1));
    // Flush any queued training samples when the app is backgrounded, which is
    // when a session usually ends on mobile.
    const onHide = () => { if (document.visibilityState === 'hidden') void flushBrain(); };
    document.addEventListener('visibilitychange', onHide);
    return () => { document.removeEventListener('visibilitychange', onHide); void flushBrain(); };
  }, []);

  useEffect(() => {
    setBrainContext({ categoryAffinity: state.preferences as unknown as Record<string, number> });
  }, [state.preferences]);

  // Re-fetch when location or derived category changes — also scroll to top
  // so the user sees a fresh feed instantly.
  useEffect(() => {
    const loadFor = `${location?.city}|${aiCategory}`;
    if (!initialFetchDone.current || loadFor === loadedForRef.current) return;
    loadedForRef.current = loadFor;
    resetAI();
    adCounter.current = 0;
    scrollRef.current?.scrollTo({ top: 0 });
    void fetchMore(aiCategory);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location?.city, aiCategory]);

  // Real geo-targeted partner posts for the partners tab (paid, per-city).
  useEffect(() => {
    if (activeMainTab !== 'partners') return;
    let cancelled = false;
    setSponsoredLoading(true);
    const city = location?.city ?? '';
    fetch(apiUrl(`/api/sponsored?city=${encodeURIComponent(city)}`))
      .then(res => (res.ok ? res.json() : null))
      .then((data: { posts?: Post[] } | null) => {
        if (!cancelled) setSponsoredPosts(data?.posts ?? []);
      })
      .catch(() => { if (!cancelled) setSponsoredPosts([]); })
      .finally(() => { if (!cancelled) setSponsoredLoading(false); });
    return () => { cancelled = true; };
  }, [activeMainTab, location?.city]);

  // Feature 4 — Push notification when background refresh adds matching events
  const prevAiIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (aiPosts.length === 0) return;
    if (prevAiIdsRef.current.size === 0) {
      prevAiIdsRef.current = new Set(aiPosts.map(p => p.id));
      return;
    }
    const newPosts = aiPosts.filter(p => !prevAiIdsRef.current.has(p.id));
    prevAiIdsRef.current = new Set(aiPosts.map(p => p.id));
    if (newPosts.length === 0) return;

    // Which post — if any — has earned an interruption. The memory is read from
    // localStorage rather than a ref, because this component unmounts every time
    // the user visits another tab: a ref meant the same post announced itself
    // again on every return, which is exactly what made this notification the
    // one people wanted turned off.
    const memory = loadNudgeMemory();
    const decision = chooseNudge({
      candidates: newPosts.map(p => ({
        id: p.id,
        category: p.category,
        hasPhoto: hasRealPhoto(p.image),
        eventDateRaw: p.eventDateRaw,
        isEvent: p.isEvent,
      })),
      topCategories: getTopCategories(preferences, aiProfile, 3),
      memory,
      city: location?.city ?? '',
      locale,
    });
    if (!decision) return;

    const match = newPosts.find(p => p.id === decision.post.id);
    if (!match) return;
    saveNudgeMemory(rememberNudge(memory, match.id));

    // The in-app list still carries the REAL post — tapping it opens that post,
    // and there the source's own title is exactly what you want to read. It is
    // only the OS-level notification that must not quote it.
    addNotification({
      id: `evt_${match.id}`,
      user: NOVA_AI_USER,
      type: match.isEvent ? 'event' : 'ai_suggestion',
      postImage: match.image,
      text: `${decision.title} — ${postTitle(match, decision.body)}`,
      timestamp: Date.now(),
      read: false,
      postId: match.id,
      post: match,
    });

    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(decision.title, {
          body: decision.body,
          icon: '/favicon.ico',
          // Same tag as the push digest family, so a new nudge REPLACES the old
          // one in the tray instead of stacking up behind it.
          tag: 'nova-nudge',
        });
      } catch { /* permission revoked */ }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiPosts.length]);

  // Snow leads the chips in winter, waits at the end in summer, and stays out of
  // places that never see any.
  const discoverChips = useMemo(() => {
    if (!canHaveSnow(location?.lat)) return DISCOVER_CHIP_CATS;
    return isSnowSeason(location?.lat) ? [SNOW_CHIP, ...DISCOVER_CHIP_CATS] : [...DISCOVER_CHIP_CATS, SNOW_CHIP];
  }, [location?.lat]);

  // Whether we know where the user is. Every tab shows ONLY real content —
  // without a city the server falls back to IP geolocation, and if that finds
  // nothing the feed shows an honest "pick your city" hero instead of filler.
  const hasCity = Boolean(location?.city);

  // Discover honours the chip filter and the For You / Recent toggle on the
  // live stream itself (the blend already rotates categories server-side).
  // Where the user is, for the own-town / nearby-towns split (src/lib/localFirst).
  const userPlace = useMemo(
    () => (location?.city && Number.isFinite(location.lat) && Number.isFinite(location.lng)
      ? { city: location.city, lat: location.lat, lng: location.lng, localKm: location.localKm, kind: location.kind }
      : null),
    [location?.city, location?.lat, location?.lng, location?.localKm, location?.kind],
  );

  // Own town first, then the towns around it — ranking only ever reorders
  // WITHIN the own-town part, so the brain can't promote a neighbour's post
  // above the user's own town. The neighbours keep the order they arrived in
  // (each page nearest-first).
  const discoverPosts = useMemo(() => {
    let pool = aiPosts;
    if (activeChipCategory) pool = pool.filter(p => p.category === activeChipCategory);
    const [ownRaw, nearby] = splitLocal(pool, userPlace);
    const local = ownRaw.map(p => relabelInTown(p, userPlace));
    if (sortMode === 'recent') {
      return { local: [...local].sort((a, b) => b.timestamp - a.timestamp), nearby };
    }
    // "For You" is where Nova Brain's trained ranker takes over. The endless
    // Discover stream is ranked page by page as it arrives (useAIFeed), so it
    // is shown in the order it came — re-ranking the whole list here on every
    // new page moved the card the user was reading. A chip filter is a short,
    // finite list, so that one is still ranked as a whole.
    return { local: activeChipCategory ? photosFirst(rankPosts(local, location?.localKm ?? 20)) : local, nearby };
  }, [aiPosts, activeChipCategory, sortMode, location?.localKm, brainTick, userPlace]);

  // Build merged feed depending on active tab
  const mergedFeed = useMemo(() => {
    type FeedItem =
      | { type: 'post'; post: Post }
      | { type: 'ad'; index: number }
      | { type: 'divider'; city: string; localEmpty: boolean; district?: string };
    const items: FeedItem[] = [];
    let adIdx = 0;

    if (activeMainTab === 'partners') {
      // Partners: REAL paid sponsored posts for this city, filtered by chip
      const filtered = partnerCatFilter
        ? sponsoredPosts.filter(p => p.category === partnerCatFilter)
        : sponsoredPosts;
      filtered.forEach((post, i) => {
        if (i > 0 && i % 3 === 0) items.push({ type: 'ad', index: adIdx++ });
        items.push({ type: 'post', post });
      });
      return items;
    }

    if (activeMainTab === 'discover') {
      let slot = 0;
      const push = (post: Post) => {
        if (adIndex(slot)) items.push({ type: 'ad', index: adIdx++ });
        items.push({ type: 'post', post });
        slot++;
      };
      discoverPosts.local.forEach(push);
      if (discoverPosts.nearby.length > 0) {
        items.push({
          type: 'divider', city: location?.city ?? '',
          localEmpty: discoverPosts.local.length === 0, district: location?.district,
        });
        discoverPosts.nearby.forEach(push);
      }
      return items;
    }

    // Events / Sightseeing / Sport: real location-based posts only.
    // Split into the user's OWN city vs. nearby towns, by the post's ACTUAL
    // distance from the user (source-agnostic — works whether the post came from
    // the DB, Ticketmaster's auto-expanded radius, or the live crawl). A small
    // town (Baden) leads with its own content; a bigger neighbour (Vienna, ~24km)
    // only appears below the "nearby towns" divider, clearly labelled.
    // Sights keep the server's order (notable / nearest), in the order pages
    // arrive. They used to be sorted by `timestamp`, which for a landmark is a
    // random moment in the last 24 hours — so the list reshuffled on every page
    // and the card being read jumped away.
    const sortOne = (arr: Post[]) => activeMainTab === 'sightseeing' ? arr : sortByEventDate(arr);
    const filterOne = (arr: Post[]) => (activeMainTab === 'events' || activeMainTab === 'sport')
      ? applyEventFilters(arr, dateFilter, priceFilter)
      : arr;

    // Same rule as Discover: the user's own town (by its own core radius AND the
    // town each post names), then every other town under the divider.
    const [ownRaw, otherTowns] = splitLocal(aiPosts, hasCity ? userPlace : null);
    const ownTown = ownRaw.map(p => relabelInTown(p, userPlace));
    const localSorted  = filterOne(sortOne(ownTown));
    const nearbySorted = filterOne(sortOne(otherTowns));

    let slot = 0;
    const pushPosts = (arr: Post[]) => arr.forEach(post => {
      if (adIndex(slot)) items.push({ type: 'ad', index: adIdx++ });
      items.push({ type: 'post', post });
      slot++;
    });

    if (localSorted.length > 0) {
      pushPosts(localSorted);
      if (nearbySorted.length > 0) {
        items.push({ type: 'divider', city: location?.city ?? '', localEmpty: false, district: location?.district });
        pushPosts(nearbySorted);
      }
    } else if (nearbySorted.length > 0) {
      // Nothing happening in the user's own town right now — be honest and lead
      // with a "nearby" note rather than passing a neighbour off as local.
      items.push({ type: 'divider', city: location?.city ?? '', localEmpty: true, district: location?.district });
      pushPosts(nearbySorted);
    }

    return items;
  }, [activeMainTab, aiPosts, discoverPosts, sponsoredPosts, dateFilter, priceFilter, partnerCatFilter, hasCity, location?.city, location?.district, userPlace]);

  // Infinite scroll + scroll-position tracking
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollTop;
    scrollYRef.current = top;
    // Only trigger a re-render when crossing the scroll-to-top threshold
    if ((top > 300) !== showScrollTop) setShowScrollTop(top > 300);

    if (top === 0 && prevScrollYRef.current > 400 && activeMainTab === 'discover') {
      resetAI();
      adCounter.current = 0;
      void fetchMore(aiCategory);
    }
    prevScrollYRef.current = top;

    // Trigger well before the actual bottom (≈4 screens of runway) so the next
    // batch is already loading — combined with the hook's 2-page prefetch the
    // user keeps a deep buffer and almost never waits on a spinner.
    const nearBottom = el.scrollHeight - top - el.clientHeight < 2400;
    if (!nearBottom) return;
    if (activeMainTab !== 'partners' && aiHasMore && !aiLoading) {
      void fetchMore(aiCategory);
    }
  }, [aiHasMore, aiLoading, fetchMore, aiCategory, resetAI, activeMainTab, showScrollTop]);

  // Keep filling while the runway below the fold is short. The scroll handler
  // only runs when the user scrolls, so a feed whose first pages were thin (a
  // small town where several categories are empty) used to sit there looking
  // finished, with nothing to scroll and no way to ask for more. Bounded: after
  // eight loads in a row that add nothing it waits for the user again.
  // A steady, cheap check rather than an effect on "loading finished": that
  // transition does not always happen (a superseded load hands over without
  // one), and when it didn't the feed silently stopped. The latest values are
  // read through a ref, so the interval itself never has to restart.
  const emptyFillsRef = useRef(0);
  const lastFillLenRef = useRef(-1);
  const fillStateRef = useRef({ aiLoading, aiHasMore, len: aiPosts.length, fetchMore, aiCategory });
  useEffect(() => {
    fillStateRef.current = { aiLoading, aiHasMore, len: aiPosts.length, fetchMore, aiCategory };
  });
  useEffect(() => {
    // A new place or tab starts with a fresh allowance.
    emptyFillsRef.current = 0;
    lastFillLenRef.current = -1;
  }, [location?.city, aiCategory]);
  useEffect(() => {
    if (activeMainTab === 'partners') return;
    const timer = setInterval(() => {
      const st = fillStateRef.current;
      if (!initialFetchDone.current || st.aiLoading || !st.aiHasMore) return;
      const el = scrollRef.current;
      // A hidden tab has no height — never load in the background for it.
      if (!el || el.clientHeight === 0) return;
      if (el.scrollHeight - el.scrollTop - el.clientHeight >= 2400) return;
      if (st.len !== lastFillLenRef.current) {
        lastFillLenRef.current = st.len;
        emptyFillsRef.current = 0;
      } else if (emptyFillsRef.current >= 20) {
        return; // twenty loads in a row added nothing — wait for the user
      }
      emptyFillsRef.current += 1;
      void st.fetchMore(st.aiCategory);
    }, 1500);
    return () => clearInterval(timer);
  }, [activeMainTab]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => el.removeEventListener('scroll', handleScroll);
  }, [handleScroll]);

  // Pull-to-refresh
  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    if (scrollRef.current?.scrollTop === 0) setTouchStart(e.touches[0].clientY);
  }, []);
  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (touchStart === null) return;
    setPullDistance(Math.max(0, Math.min(80, e.touches[0].clientY - touchStart)));
  }, [touchStart]);
  const handleTouchEnd = useCallback(() => {
    if (pullDistance > 55) {
      setIsRefreshing(true);
      setPullDistance(0);
      setTouchStart(null);
      resetAI();
      adCounter.current = 0;
      void fetchMore(aiCategory);
      setTimeout(() => {
        setIsRefreshing(false);
        scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      }, 900);
    } else {
      setPullDistance(0);
      setTouchStart(null);
    }
  }, [pullDistance, resetAI, fetchMore, aiCategory]);

  function handleMainTabChange(tab: MainTab) {
    if (tab === activeMainTab) return;
    // Learn from which section the user opens (events / sights / sport).
    if (tab === 'events') learnCategory('events');
    else if (tab === 'sightseeing') learnCategory('sightseeing');
    else if (tab === 'sport') learnCategory('sports');
    setActiveMainTab(tab);
    setActiveChipCategory(null);
    setDateFilter('all');
    setPriceFilter('all');
    setShowFilters(false);
    setPartnerCatFilter(null);
    scrollRef.current?.scrollTo({ top: 0 });
  }

  // ── "Trending near you" rail (discover) ───────────────────────────────────
  // A curated top-of-feed strip: real-photo posts scored by how soon (events) and
  // how near they are. Tapping one jumps the feed to it.
  const trendingPosts = useMemo(() => {
    if (activeMainTab !== 'discover' || !hasCity) return [];
    const score = (p: Post) => {
      let s = 0;
      if (p.isEvent && p.eventDateRaw) {
        const days = Math.max(0, (new Date(p.eventDateRaw).getTime() - Date.now()) / 86_400_000);
        s += Math.max(0, 30 - days) + 6; // upcoming events lead
      }
      if (typeof p.distanceKm === 'number') s += Math.max(0, 25 - p.distanceKm);
      return s;
    };
    const realPhoto = aiPosts.filter(p => hasRealPhoto(p.image));
    const pool = realPhoto.length >= 3 ? realPhoto : aiPosts;
    return [...pool].sort((a, b) => score(b) - score(a)).slice(0, 8);
  }, [activeMainTab, hasCity, aiPosts]);

  const handleSelectTrending = useCallback((postId: string) => {
    const el = scrollRef.current?.querySelector(`[data-post-id="${CSS.escape(postId)}"]`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const isTabLoading = activeMainTab === 'partners'
    ? sponsoredLoading && mergedFeed.length === 0
    : aiLoading && mergedFeed.length === 0;

  // Skeleton is a FALLBACK, not a default: only reveal it if the first content
  // hasn't arrived within a short grace period. Cached or fast responses (the
  // common case) never trigger a skeleton flash — the feed just appears.
  const [showSkeleton, setShowSkeleton] = useState(false);
  useEffect(() => {
    if (!isTabLoading) { setShowSkeleton(false); return; }
    const t = setTimeout(() => setShowSkeleton(true), 400);
    return () => clearTimeout(t);
  }, [isTabLoading]);

  return (
    <>
      <div className="flex flex-col h-full">
        {/* Top bar */}
        <div className="glass flex items-center justify-between gap-2 px-4 flex-shrink-0" style={{ height: 56, borderBottom: '1px solid #1e1e2a' }}>
          <div className="flex items-center gap-2 flex-shrink-0">
            <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ background: 'linear-gradient(135deg, #8b5cf6, #ec4899)' }}>
              <Compass size={15} color="white" strokeWidth={2.5} />
            </div>
            {/* The wordmark gives way on phones narrower than 360px, where the
                live location label needs the room more than the name does. */}
            <h1 className="text-xl font-bold hidden min-[360px]:block" style={{ background: 'linear-gradient(135deg, #c4b5fd, #f0abfc)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', backgroundClip: 'text' }}>
              Nova
            </h1>
          </div>

          <div className="flex items-center gap-2 min-w-0">
            {locationPaused && (
              <motion.button whileTap={{ scale: 0.88 }} aria-label="Update my location" disabled={locating}
                onClick={() => { setLocating(true); void onUpdateLocation().then(ok => { setLocating(false); if (!ok) onOpenCityExplorer(); }); }}
                className="w-8 h-8 flex items-center justify-center rounded-full flex-shrink-0"
                style={{ background: 'rgba(34,197,94,0.1)', border: '1px solid rgba(34,197,94,0.3)', color: '#4ade80' }}>
                {locating ? <Loader2 size={15} className="animate-spin" /> : <LocateFixed size={15} />}
              </motion.button>
            )}
            {location?.city ? (
              // Live: a pulsing dot and the neighbourhood the user is in right
              // now, kept current by the GPS watch in useLocation. Truncates
              // rather than wraps so the top bar holds on a 320px phone.
              <motion.button whileTap={{ scale: 0.92 }} onClick={onOpenCityExplorer}
                className="flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium min-w-0"
                title={location.area ? `${location.area}, ${location.city}` : location.city}
                aria-label={`${location.live ? 'Live location: ' : 'Location: '}${location.area ? `${location.area}, ` : ''}${location.city}`}
                style={{ background: 'rgba(139,92,246,0.1)', color: '#a78bfa', border: '1px solid rgba(139,92,246,0.2)', maxWidth: 'min(46vw, 210px)' }}>
                {location.live
                  ? <span className="live-dot flex-shrink-0" aria-hidden="true" />
                  : <MapPin size={10} className="flex-shrink-0" />}
                <span className="truncate">
                  {location.live && location.area ? `${location.area}, ${location.city}` : location.city}
                </span>
              </motion.button>
            ) : (
              <motion.button whileTap={{ scale: 0.92 }} onClick={onOpenCityExplorer}
                className="flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium"
                style={{ background: 'rgba(236,72,153,0.1)', color: '#f9a8d4', border: '1px solid rgba(236,72,153,0.2)' }}>
                <MapPin size={10} /> {t.feed.chooseCity}
              </motion.button>
            )}

            {activeMainTab === 'discover' && (
              <motion.button
                whileTap={{ scale: 0.92 }}
                onClick={() => setSortMode(m => m === 'for_you' ? 'recent' : 'for_you')}
                className="flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-full whitespace-nowrap flex-shrink-0"
                style={{ background: 'rgba(139,92,246,0.12)', color: '#a78bfa', border: '1px solid rgba(139,92,246,0.2)' }}
              >
                {sortMode === 'for_you' ? <><Sparkles size={10} /> {t.feed.forYou}</> : <><RefreshCw size={10} /> {t.feed.recent}</>}
                <ChevronDown size={9} />
              </motion.button>
            )}

            {/* Notifications bell (Instagram-style) */}
            <motion.button
              whileTap={{ scale: 0.88 }}
              onClick={onOpenNotifications}
              aria-label="Notifications"
              className="relative w-8 h-8 flex items-center justify-center rounded-full flex-shrink-0"
              style={{ background: '#1a1a24', border: '1px solid #2a2a38' }}
            >
              <Bell size={16} style={{ color: '#c4b5fd' }} />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-4 h-4 rounded-full flex items-center justify-center text-white font-bold"
                  style={{ background: 'linear-gradient(135deg, #ec4899, #8b5cf6)', fontSize: 9, padding: '0 3px' }}>
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </motion.button>
          </div>
        </div>

        {/* ── Main category tabs ── */}
        <div className="flex flex-shrink-0" style={{ borderBottom: '1px solid #1e1e2a', background: '#0d0d16' }}>
          {([
            { id: 'events',      label: t.feed.events,      emoji: '🎉' },
            { id: 'sightseeing', label: t.feed.sightseeing, emoji: '🏛️' },
            { id: 'sport',       label: t.feed.sport,       emoji: '⚽' },
            { id: 'partners',    label: t.feed.partners,    emoji: '✨' },
          ] as { id: MainTab; label: string; emoji: string }[]).map(({ id, label, emoji }) => {
            const isActive = activeMainTab === id;
            return (
              <motion.button
                key={id}
                whileTap={{ scale: 0.95 }}
                onClick={() => handleMainTabChange(id)}
                className="flex-1 flex flex-col items-center justify-center py-2.5 relative"
                style={{ minWidth: 0 }}
              >
                <span className="text-base leading-none mb-0.5">{emoji}</span>
                <span className="text-xs font-bold" style={{ color: isActive ? '#c4b5fd' : '#555566' }}>
                  {label}
                </span>
                {isActive && (
                  <motion.div
                    layoutId="tab-indicator"
                    className="absolute bottom-0 left-2 right-2 h-0.5 rounded-full"
                    style={{ background: 'linear-gradient(90deg, #8b5cf6, #ec4899)' }}
                  />
                )}
              </motion.button>
            );
          })}
        </div>

        {/* Pull-to-refresh indicator */}
        <AnimatePresence>
          {(pullDistance > 10 || isRefreshing) && (
            <motion.div
              initial={{ height: 0 }}
              animate={{ height: isRefreshing ? 44 : Math.min(pullDistance * 0.55, 44) }}
              exit={{ height: 0 }}
              className="flex items-center justify-center overflow-hidden flex-shrink-0"
              style={{ borderBottom: '1px solid #1a1a24' }}
            >
              <motion.div animate={isRefreshing ? { rotate: 360 } : {}} transition={isRefreshing ? { repeat: Infinity, duration: 0.8, ease: 'linear' } : {}}>
                <RefreshCw size={18} style={{ color: '#8b5cf6' }} />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Scrollable content */}
        <div
          ref={scrollRef}
          className="tab-content flex-1 overflow-y-auto"
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          {/* Enable-location banner — shown until we know the user's city or dismissed */}
          <AnimatePresence>
            {!hasCity && !locationBannerDismissed && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="px-4 py-3 overflow-hidden"
                style={{ borderBottom: '1px solid #1a1a24' }}
              >
                <div className="rounded-2xl p-3" style={{ background: 'linear-gradient(135deg, rgba(139,92,246,0.12), rgba(236,72,153,0.08))', border: '1px solid rgba(139,92,246,0.2)' }}>
                  <div className="flex items-center gap-2 mb-2">
                    <MapPin size={13} style={{ color: '#c4b5fd' }} />
                    <span className="text-xs font-bold text-white flex-1">{t.feed.enableLocationTitle}</span>
                    <button onClick={() => setLocationBannerDismissed(true)} style={{ color: '#555566' }}>
                      <X size={14} />
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <motion.button whileTap={{ scale: 0.95 }} onClick={onOpenLocationPrompt}
                      className="flex-1 py-2 rounded-xl text-xs font-bold text-white"
                      style={{ background: 'linear-gradient(135deg, #8b5cf6, #ec4899)' }}>
                      📍 {t.settings.locationOff}
                    </motion.button>
                    <motion.button whileTap={{ scale: 0.95 }} onClick={onOpenCityExplorer}
                      className="flex-1 py-2 rounded-xl text-xs font-bold"
                      style={{ background: '#1a1a24', color: '#c4b5fd', border: '1px solid #2a2a38' }}>
                      🏙️ {t.feed.chooseCity}
                    </motion.button>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Category chips — discover mode only */}
          {activeMainTab === 'discover' && (
            <div className="relative flex-shrink-0" style={{ borderBottom: '1px solid #1a1a24' }}>
            <div className="flex gap-2 px-4 py-3 overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
              {discoverChips.map(({ emoji, catKey, cat }) => {
                const isActive = activeChipCategory === cat;
                const label = t.categories[catKey as keyof typeof t.categories] ?? catKey;
                return (
                  <motion.button
                    key={cat}
                    whileTap={{ scale: 0.92 }}
                    onClick={() => {
                      const next = isActive ? null : cat;
                      setActiveChipCategory(next);
                      // Opening a category is an implicit interest signal — let
                      // Nova quietly learn from what the user actually browses.
                      if (next) learnCategory(next);
                    }}
                    className="flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold"
                    style={{
                      background: isActive ? 'linear-gradient(135deg, #8b5cf6, #ec4899)' : '#1a1a24',
                      color: isActive ? 'white' : '#888899',
                      border: isActive ? 'none' : '1px solid #2a2a38',
                    }}
                  >
                    {emoji} {label}
                  </motion.button>
                );
              })}
            </div>
            <div className="absolute right-0 top-0 bottom-0 w-8 pointer-events-none" style={{ background: 'linear-gradient(to right, transparent, #0a0a0f)' }} />
            </div>
          )}

          {/* Feature 3 — Date + Price filters for Events and Sport tabs */}
          {(activeMainTab === 'events' || activeMainTab === 'sport') && (
            <div>
              {/* Filter toggle bar */}
              <div className="flex items-center gap-2 px-4 py-2.5" style={{ borderBottom: '1px solid #1a1a24' }}>
                <motion.button
                  whileTap={{ scale: 0.94 }}
                  onClick={() => setShowFilters(f => !f)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold"
                  style={{
                    background: (dateFilter !== 'all' || priceFilter !== 'all') ? 'linear-gradient(135deg, #8b5cf6, #ec4899)' : '#1a1a24',
                    color: (dateFilter !== 'all' || priceFilter !== 'all') ? 'white' : '#888899',
                    border: '1px solid #2a2a38',
                  }}
                >
                  <SlidersHorizontal size={12} />
                  {t.feed.filters}
                  {(dateFilter !== 'all' || priceFilter !== 'all') && (
                    <span className="w-1.5 h-1.5 rounded-full bg-white" />
                  )}
                </motion.button>

                {/* Active filter chips */}
                {dateFilter !== 'all' && (
                  <motion.button whileTap={{ scale: 0.94 }} onClick={() => setDateFilter('all')}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold"
                    style={{ background: 'rgba(139,92,246,0.2)', color: '#c4b5fd', border: '1px solid rgba(139,92,246,0.35)' }}>
                    {dateFilter === 'today' ? t.feed.today : dateFilter === 'weekend' ? t.feed.weekend : dateFilter === 'week' ? t.feed.thisWeek : t.feed.thisMonth} ✕
                  </motion.button>
                )}
                {priceFilter !== 'all' && (
                  <motion.button whileTap={{ scale: 0.94 }} onClick={() => setPriceFilter('all')}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold"
                    style={{ background: 'rgba(236,72,153,0.2)', color: '#f9a8d4', border: '1px solid rgba(236,72,153,0.35)' }}>
                    {priceFilter === 'free' ? t.feed.free : priceFilter === 'u20' ? 'Under €20' : 'Under €50'} ✕
                  </motion.button>
                )}
              </div>

              {/* Expanded filter panel */}
              <AnimatePresence>
                {showFilters && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.2 }}
                    className="overflow-hidden"
                    style={{ borderBottom: '1px solid #1a1a24', background: '#0d0d16' }}
                  >
                    <div className="px-4 pt-3 pb-2">
                      <p className="text-xs font-bold mb-2" style={{ color: '#666677' }}>{t.feed.date}</p>
                      <div className="flex gap-2 flex-wrap mb-3">
                        {DATE_FILTER_IDS.map(id => {
                          const label = id === 'all' ? t.feed.allDates : id === 'today' ? t.feed.today : id === 'weekend' ? t.feed.weekend : id === 'week' ? t.feed.thisWeek : t.feed.thisMonth;
                          return (
                            <motion.button key={id} whileTap={{ scale: 0.93 }}
                              onClick={() => setDateFilter(id)}
                              className="px-3 py-1.5 rounded-full text-xs font-semibold"
                              style={{
                                background: dateFilter === id ? 'linear-gradient(135deg, #8b5cf6, #ec4899)' : '#1a1a24',
                                color: dateFilter === id ? 'white' : '#888899',
                                border: dateFilter === id ? 'none' : '1px solid #2a2a38',
                              }}>
                              {label}
                            </motion.button>
                          );
                        })}
                      </div>
                      <p className="text-xs font-bold mb-2" style={{ color: '#666677' }}>{t.feed.price}</p>
                      <div className="flex gap-2 flex-wrap">
                        {PRICE_FILTER_IDS.map(id => {
                          const label = id === 'all' ? t.feed.anyPrice : id === 'free' ? t.feed.free : id === 'u20' ? 'Under €20' : 'Under €50';
                          return (
                            <motion.button key={id} whileTap={{ scale: 0.93 }}
                              onClick={() => setPriceFilter(id)}
                              className="px-3 py-1.5 rounded-full text-xs font-semibold"
                              style={{
                                background: priceFilter === id ? 'linear-gradient(135deg, #8b5cf6, #ec4899)' : '#1a1a24',
                                color: priceFilter === id ? 'white' : '#888899',
                                border: priceFilter === id ? 'none' : '1px solid #2a2a38',
                              }}>
                              {label}
                            </motion.button>
                          );
                        })}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}

          {/* Tab header for non-discover tabs */}
          {activeMainTab !== 'discover' && (
            <div className="flex items-center gap-2 px-4 py-3" style={{ background: 'rgba(139,92,246,0.05)', borderBottom: '1px solid #1a1a24' }}>
              {activeMainTab === 'partners' ? (
                <>
                  <span style={{ color: '#f59e0b' }}>✨</span>
                  <span className="text-xs font-bold" style={{ color: '#f59e0b' }}>Local Businesses &amp; Partners</span>
                  <span className="text-xs ml-auto px-2 py-0.5 rounded-full" style={{ color: '#f59e0b', background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.25)' }}>Promoted</span>
                </>
              ) : (
                <>
                  <Sparkles size={13} style={{ color: '#8b5cf6' }} />
                  <span className="text-xs font-bold" style={{ color: '#a78bfa' }}>
                    {activeMainTab === 'events' && `${t.feed.eventsNear} ${location?.city || 'you'}`}
                    {activeMainTab === 'sightseeing' && `${t.feed.sightseeingNear} ${location?.city || 'you'}`}
                    {activeMainTab === 'sport' && `${t.feed.sportNear} ${location?.city || 'you'}`}
                  </span>
                  {activeMainTab !== 'sightseeing' && (
                    <span className="text-xs ml-2" style={{ color: '#444455' }}>{t.feed.sortedByDate}</span>
                  )}
                  {aiLoading && <Loader2 size={11} style={{ color: '#8b5cf6', marginLeft: 'auto' }} className="animate-spin" />}
                  {!aiLoading && <div className="w-1.5 h-1.5 rounded-full ml-auto" style={{ background: '#22c55e' }} />}
                </>
              )}
            </div>
          )}

          {/* Partner category filter chips */}
          {activeMainTab === 'partners' && (
            <div
              className="flex gap-2 px-4 py-3 overflow-x-auto flex-shrink-0"
              style={{ borderBottom: '1px solid #1a1a24', background: '#0d0d16' }}
            >
              {PARTNER_CHIP_CATS.map(({ emoji, label, cat }) => {
                const isActive = partnerCatFilter === cat;
                return (
                  <motion.button
                    key={cat ?? 'all'}
                    whileTap={{ scale: 0.92 }}
                    onClick={() => setPartnerCatFilter(cat)}
                    className="flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold"
                    style={{
                      background: isActive ? 'linear-gradient(135deg, #f59e0b, #ec4899)' : '#1a1a24',
                      color: isActive ? 'white' : '#888899',
                      border: isActive ? 'none' : '1px solid #2a2a38',
                    }}
                  >
                    {emoji} {label}
                  </motion.button>
                );
              })}
            </div>
          )}

          {/* Location AI header — discover only. Time-aware greeting + the
              user's city/district makes the feed feel live and personal. */}
          {activeMainTab === 'discover' && location?.enabled && aiPosts.length > 0 && (
            <div className="flex items-center gap-2 px-4 py-2.5" style={{ background: 'rgba(139,92,246,0.05)', borderBottom: '1px solid #1a1a24' }}>
              <span className="text-sm leading-none">{greeting().emoji}</span>
              <span className="text-xs font-semibold" style={{ color: '#a78bfa' }}>
                {greeting().text} — what&apos;s on in {location.kind === 'village' ? 'and around ' : ''}{location.city}
              </span>
              <div className="w-1.5 h-1.5 rounded-full ml-auto" style={{ background: '#22c55e' }} />
              <span className="text-xs" style={{ color: '#556' }}>Live</span>
            </div>
          )}

          {/* Trending-near-you rail — discover only, a curated lead-in */}
          {activeMainTab === 'discover' && trendingPosts.length >= 3 && (
            <TrendingRail posts={trendingPosts} onSelect={handleSelectTrending} />
          )}

          {/* Loading fallback — only appears if content is slow to arrive
              (delayed), so a fast/cached feed never flashes a skeleton. */}
          {showSkeleton && (
            <>
              <div className="flex items-center justify-center gap-2 py-3">
                <Loader2 size={13} style={{ color: '#8b5cf6' }} className="animate-spin" />
                <p className="text-xs font-medium" style={{ color: '#777788' }}>
                  {location?.city
                    ? `${t.feed.findingEvents} ${location.city}…`
                    : t.feed.loading}
                </p>
              </div>
              <FeedSkeleton count={4} />
            </>
          )}

          {/* No-city hero — the honest cold-start state: pick where you are and
              the feed fills with real local content. Never demo filler. */}
          {!isTabLoading && !aiLoading && activeMainTab === 'discover' && !hasCity && mergedFeed.length === 0 && (
            <div className="flex flex-col items-center justify-center py-20 px-8 gap-4">
              <div className="w-20 h-20 rounded-3xl flex items-center justify-center"
                style={{ background: 'linear-gradient(135deg, rgba(139,92,246,0.2), rgba(236,72,153,0.15))', border: '1px solid rgba(139,92,246,0.3)' }}>
                <span style={{ fontSize: 38 }}>🌍</span>
              </div>
              <p className="text-lg font-bold text-white text-center">What&apos;s happening near you?</p>
              <p className="text-sm text-center leading-relaxed" style={{ color: '#888899', maxWidth: 280 }}>
                Nova shows real events, concerts, food spots and things to do around you — tell us where you are to start.
              </p>
              <div className="flex flex-col gap-2.5 w-full max-w-xs mt-2">
                <motion.button whileTap={{ scale: 0.96 }} onClick={onOpenLocationPrompt}
                  className="w-full py-3 rounded-2xl text-sm font-bold text-white flex items-center justify-center gap-2"
                  style={{ background: 'linear-gradient(135deg, #8b5cf6, #ec4899)', boxShadow: '0 4px 20px rgba(139,92,246,0.4)' }}>
                  <MapPin size={15} /> Use my location
                </motion.button>
                <motion.button whileTap={{ scale: 0.96 }} onClick={onOpenCityExplorer}
                  className="w-full py-3 rounded-2xl text-sm font-bold flex items-center justify-center gap-2"
                  style={{ background: '#1a1a24', color: '#c4b5fd', border: '1px solid #2a2a38' }}>
                  🏙️ {t.feed.chooseCity}
                </motion.button>
              </div>
            </div>
          )}

          {/* Partners empty state — honest: no paid partners here yet, so pitch
              local businesses instead of showing invented ones. */}
          {!isTabLoading && activeMainTab === 'partners' && !sponsoredLoading && mergedFeed.length === 0 && (
            <div className="flex flex-col items-center justify-center py-20 px-8 gap-4">
              <div className="w-16 h-16 rounded-3xl flex items-center justify-center"
                style={{ background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.3)' }}>
                <Store size={30} style={{ color: '#f59e0b' }} />
              </div>
              <p className="text-base font-bold text-white text-center">
                No partner offers{location?.city ? ` in ${location.city}` : ''} yet
              </p>
              <p className="text-sm text-center leading-relaxed" style={{ color: '#888899', maxWidth: 280 }}>
                Local restaurants, bars, hotels and experiences can promote themselves here — geo-targeted to people exploring{location?.city ? ` ${location.city}` : ' their city'}.
              </p>
              {canShowBusinessPortal() && (
                <motion.button whileTap={{ scale: 0.96 }} onClick={() => { void openHostedPage('/business'); }}
                  className="mt-1 px-6 py-3 rounded-2xl text-sm font-bold"
                  style={{ background: 'linear-gradient(135deg, #f59e0b, #f97316)', color: '#0a0a0f' }}>
                  ✨ List your business
                </motion.button>
              )}
            </div>
          )}

          {/* Honest empty state — no invented content when sources are empty */}
          {!isTabLoading && !aiLoading && activeMainTab !== 'partners' && mergedFeed.length === 0 && (hasCity || activeMainTab !== 'discover') && (
            <div className="flex flex-col items-center justify-center py-16 px-8 gap-3">
              <div className="w-14 h-14 rounded-2xl flex items-center justify-center" style={{ background: 'rgba(139,92,246,0.1)', border: '1px solid rgba(139,92,246,0.2)' }}>
                <MapPin size={26} style={{ color: '#a78bfa' }} />
              </div>
              <p className="text-sm font-bold text-white text-center">
                {emptyReason === 'places_unavailable'
                  ? "Couldn't reach the places service"
                  : location?.city
                    ? `No ${activeMainTab === 'events' ? 'events' : activeMainTab === 'sightseeing' ? 'sightseeing spots' : activeMainTab === 'sport' ? 'sports events' : 'content'} found near ${location.city} yet`
                    : t.profile.noUpcomingEvents}
              </p>
              <p className="text-xs text-center" style={{ color: '#888899' }}>
                {/* An outage and a genuinely quiet area are different things, and
                    saying so is the difference between a broken-feeling app and
                    an honest one. */}
                {emptyReason === 'places_unavailable'
                  ? 'Our map data provider is not responding right now. Your other tabs still work — try again in a moment.'
                  : location?.city
                    ? `We're growing our ${location.city} listings — pull down to refresh or check back soon!`
                    : t.feed.pullRefresh}
              </p>
              {emptyReason === 'places_unavailable' && (
                <motion.button
                  whileTap={{ scale: 0.95 }}
                  onClick={() => { resetAI(); void fetchMore(aiCategory); }}
                  className="mt-2 px-5 py-2 rounded-full text-xs font-bold"
                  style={{ background: 'linear-gradient(135deg, #8b5cf6, #ec4899)', color: 'white' }}
                >
                  Try again
                </motion.button>
              )}
              {activeMainTab !== 'discover' && emptyReason !== 'places_unavailable' && (
                <motion.button
                  whileTap={{ scale: 0.95 }}
                  onClick={() => setActiveMainTab('discover')}
                  className="mt-2 px-5 py-2 rounded-full text-xs font-bold"
                  style={{ background: 'linear-gradient(135deg, #8b5cf6, #ec4899)', color: 'white' }}
                >
                  Browse Discover instead
                </motion.button>
              )}
            </div>
          )}

          {/* Feed items */}
          {!isTabLoading && (
            <div>
              {mergedFeed.map((item, i) => {
                if (item.type === 'ad') {
                  return <AdSlot key={`ad_${item.index}`} index={item.index} />;
                }
                if (item.type === 'divider') {
                  return (
                    <div key={`divider_${i}`} className="px-4 py-6 flex flex-col items-center text-center gap-1.5"
                      style={{ background: 'linear-gradient(180deg, rgba(139,92,246,0.10), transparent)', borderTop: '1px solid #1e1e2a', borderBottom: '1px solid #1e1e2a' }}>
                      <div className="w-9 h-9 rounded-full flex items-center justify-center mb-0.5" style={{ background: 'rgba(139,92,246,0.15)' }}>
                        <span style={{ fontSize: 18 }}>{item.localEmpty ? '📍' : '🎉'}</span>
                      </div>
                      {/* The line is drawn at the town itself now (src/lib/
                          localFirst.ts), not its district — so the copy names
                          the town and nothing wider. */}
                      {item.localEmpty ? (
                        <>
                          <p className="text-sm font-bold text-white">Nothing listed in {location?.kind === 'village' ? 'and around ' : ''}{item.city} right now</p>
                          <p className="text-xs max-w-[260px]" style={{ color: '#888899' }}>
                            {item.city} looks quiet at the moment — here&apos;s what&apos;s on in the towns around it, closest first 👇
                          </p>
                        </>
                      ) : (
                        <>
                          <p className="text-sm font-bold text-white">You&apos;ve seen everything in {location?.kind === 'village' ? 'and around ' : ''}{item.city}!</p>
                          <p className="text-xs max-w-[260px]" style={{ color: '#888899' }}>
                            Keep scrolling for the towns around {item.city}, closest first 👇
                          </p>
                        </>
                      )}
                    </div>
                  );
                }
                const post = item.post;
                return (
                  <div key={post.id} data-post-id={post.id}>
                    {activeMainTab === 'discover' && i > 0 && i % 6 === 0 && (
                      <div className="flex items-center gap-2 px-4 py-2" style={{ background: 'rgba(139,92,246,0.04)', borderBottom: '1px solid #1a1a24' }}>
                        <Sparkles size={12} style={{ color: '#8b5cf6' }} />
                        <span className="text-xs font-semibold" style={{ color: '#6648aa' }}>
                          {i === 6 ? t.feed.basedOnInterests : i === 12 ? t.feed.moreLove : t.feed.curatedForYou}
                        </span>
                      </div>
                    )}
                    {/* The first few cards fade in. The wrapper is the SAME
                        element for every card: it used to be a motion.div for
                        positions 0–4 and nothing after, so a card pushed past
                        position 5 by newly loaded posts changed element type —
                        and React threw the whole card away and rebuilt it,
                        resetting its photo slideshow, expanded caption and any
                        sheet the user had open on it. */}
                    <div
                      className={i < 5 ? 'feed-enter' : undefined}
                      style={i < 5 ? { animationDelay: `${i * 40}ms` } : undefined}
                    >
                      <PostComponent post={post} showHint={i === 0} eager={i < 3} />
                    </div>
                  </div>
                );
              })}

              {/* Loading more spinner */}
              {aiLoading && mergedFeed.length > 0 && (
                <div className="flex items-center justify-center gap-2 py-6">
                  <Loader2 size={20} style={{ color: '#8b5cf6' }} className="animate-spin" />
                  <span className="text-xs font-medium" style={{ color: '#555566' }}>
                    {location?.city ? `${t.feed.findingMore} ${location.city}…` : t.feed.loadingMore}
                  </span>
                </div>
              )}

              {/* End of feed */}
              {!aiLoading && (activeMainTab === 'partners' || !aiHasMore) && mergedFeed.length > 0 && (
                <div className="flex flex-col items-center py-8 px-4">
                  <div className="w-10 h-10 rounded-full flex items-center justify-center mb-3" style={{ background: 'rgba(139,92,246,0.1)' }}>
                    <Sparkles size={20} style={{ color: '#8b5cf6' }} />
                  </div>
                  <p className="text-sm font-semibold text-white">
                    {activeMainTab === 'partners' ? '🏪 List your business on Nova' : t.feed.allCaughtUp}
                  </p>
                  <p className="text-xs mt-1 text-center" style={{ color: '#555566' }}>
                    {activeMainTab === 'partners'
                      ? 'Restaurants, bars, rentals & more — reach thousands of users. contact@nova-app.com'
                      : t.feed.pullRefresh}
                  </p>
                </div>
              )}
            </div>
          )}

          <div style={{ height: `calc(${NAV_CLEARANCE} + 24px)` }} />
        </div>
      </div>

      {/* Scroll-to-top button */}
      <AnimatePresence>
        {showScrollTop && (
          <motion.button
            initial={{ opacity: 0, y: 8, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.9 }}
            transition={{ duration: 0.2 }}
            onClick={() => scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
            className="fixed left-1/2 z-30 flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold text-white shadow-xl"
            style={{
              top: 164,
              transform: 'translateX(-50%)',
              background: 'linear-gradient(135deg, #8b5cf6, #ec4899)',
              boxShadow: '0 4px 16px rgba(139,92,246,0.45)',
            }}
          >
            <RefreshCw size={13} /> {t.feed.backToTop}
          </motion.button>
        )}
      </AnimatePresence>
    </>
  );
}
