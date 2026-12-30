'use client';

import { memo, useState, useCallback, useEffect, useMemo, useRef, startTransition, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import SplashScreen from '@/components/SplashScreen';
import BottomNav, { Tab } from '@/components/BottomNav';
import FeedTab from '@/components/FeedTab';
import SearchTab from '@/components/SearchTab';
import NotificationsTab from '@/components/NotificationsTab';
import ProfileTab from '@/components/ProfileTab';
import GroupsTab from '@/components/GroupsTab';
import AuthModal from '@/components/AuthModal';
import CityExplorer from '@/components/CityExplorer';
import ToastContainer from '@/components/ToastContainer';
import ChatTab from '@/components/ChatTab';
import FarAwayTab from '@/components/FarAwayTab';
import LocationPermissionPrompt from '@/components/LocationPermissionPrompt';
import { useApp, setSupabaseUser } from '@/context/AppContext';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { LanguageProvider, useLanguage } from '@/context/LanguageContext';
import { getUserInteractions } from '@/lib/supabase';
import { setFriendsGoingUser } from '@/lib/friendsGoing';
import ErrorBoundary from '@/components/ErrorBoundary';
import NativeShell from '@/components/NativeShell';
import Onboarding from '@/components/Onboarding';
import { useLocation } from '@/hooks/useLocation';
import { useDeviceFrame } from '@/hooks/useDeviceFrame';
import { initNotifications, subscribeToPush, setAppBadge, clearAppBadge, dismissActiveNotifications } from '@/lib/notifications';
import { getTopCategories } from '@/lib/aiEngine';
import { LocationState, Post } from '@/types';

// All opened tabs stay mounted, so without this every tab switch and every sheet
// that opens re-rendered all six of them. Each still updates itself through the
// app context when its own data changes.
const Feed = memo(FeedTab);
const Explore = memo(SearchTab);
const FarAway = memo(FarAwayTab);
const Groups = memo(GroupsTab);
const Chat = memo(ChatTab);
const Profile = memo(ProfileTab);

const ALL_TABS: Tab[] = ['feed', 'explore', 'faraway', 'groups', 'chat', 'profile'];
// Tabs worth loading before they're asked for: both open on a network fetch
// that takes seconds when cold. The rest are light and open instantly anyway.
const PRELOAD_TABS: Tab[] = ['explore', 'faraway'];
const PRELOAD_FIRST_MS = 2500;   // after the feed has had its head start
const PRELOAD_GAP_MS = 2000;

// Skip background preloading when the user has asked the browser to save data
// or is on a very slow connection — there it would compete with the feed.
function shouldPreload(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData) return false;
  if (conn?.effectiveType && /(^|-)2g$/.test(conn.effectiveType)) return false;
  return true;
}

function AppShell() {
  const { state, ready, unreadCount, setLocation, markSeenLocationPrompt, syncInteractions } = useApp();
  const { user } = useAuth();
  const { locale } = useLanguage();
  const [splashDone,         setSplashDone]         = useState(false);
  const [activeTab,          setActiveTab]           = useState<Tab>('feed');
  const [showAuth,           setShowAuth]            = useState(false);
  const [showCityExplorer,   setShowCityExplorer]    = useState(false);
  const [showLocationPrompt, setShowLocationPrompt]  = useState(false);
  const [showNotifications,  setShowNotifications]   = useState(false);

  useDeviceFrame();
  const { location, permission, paused, requestLocation, setManualLocation } = useLocation();
  const handleSplashComplete = useCallback(() => setSplashDone(true), []);

  // Register the service worker once. Safe no-op when unsupported.
  useEffect(() => {
    void initNotifications();
  }, []);

  // Clear any lingering OS notification banners whenever the app is opened or
  // brought to the foreground — not just when the user taps a notification
  // directly. Without this, reading a post from inside the app leaves the
  // banner sitting in the notification tray/lock-screen indefinitely.
  useEffect(() => {
    function handleForeground() {
      if (document.visibilityState === 'visible') {
        void dismissActiveNotifications();
      }
    }
    handleForeground();
    document.addEventListener('visibilitychange', handleForeground);
    window.addEventListener('focus', handleForeground);
    return () => {
      document.removeEventListener('visibilitychange', handleForeground);
      window.removeEventListener('focus', handleForeground);
    };
  }, []);

  // Subscribe to web push with the user's city so the daily digest can send
  // "events near you". Re-runs when the city changes. Gated: no-ops without a
  // VAPID key. Depends only on the city so it doesn't re-fire on every render.
  useEffect(() => {
    const loc = state.location;
    if (!loc?.city) return;
    // Send the user's learned top interests too, so the daily push can be
    // personalised ("for the music lovers near you") instead of generic.
    const categories = getTopCategories(state.preferences, state.aiProfile, 3);
    // `locale` rides along so the server can write the whole notification in the
    // user's own language. Re-fires when they change it in Settings.
    void subscribeToPush({ city: loc.city, lat: loc.lat, lng: loc.lng, categories, userId: user?.id, locale });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.location?.city, user?.id, locale]);

  // Keep the app-icon badge in sync with unread notifications — like any other
  // app. While the notifications panel is open the user is actively reading them,
  // so we clear the icon badge immediately (the in-app unread dots stay until a
  // notification is actually read). No-op on platforms without the Badging API.
  useEffect(() => {
    if (showNotifications) clearAppBadge();
    else setAppBadge(unreadCount);
  }, [unreadCount, showNotifications]);

  // Sync Supabase user ID and load remote interactions when auth state changes
  useEffect(() => {
    setSupabaseUser(user?.id ?? null);
    setFriendsGoingUser(user?.id ?? null);
    if (user) {
      getUserInteractions(user.id).then(data => {
        if (data) syncInteractions({ ...data, posts: data.posts as unknown as Post[] });
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Mirror the useLocation state (device GPS *and* hand-picked cities) into the
  // global context. The hook hands out a new object only when something really
  // changed (position, town, area, live flag). Depends ONLY on `location` — not on `setLocation`, whose
  // identity changes every render and would otherwise re-fire this effect and
  // re-push a stale GPS city over a city the user just picked by hand.
  useEffect(() => {
    if (location && location.enabled) setLocation(location);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location]);

  // Show location prompt once after onboarding
  useEffect(() => {
    if (splashDone && state.hasOnboarded && !state.hasSeenLocationPrompt && !state.location?.city && permission === 'prompt') {
      const t = setTimeout(() => setShowLocationPrompt(true), 1500);
      return () => clearTimeout(t);
    }
  }, [splashDone, state.hasOnboarded, state.hasSeenLocationPrompt, permission]);

  async function handleEnableLocation() {
    setShowLocationPrompt(false);
    markSeenLocationPrompt();
    await requestLocation();
  }

  function handleDismissLocation() {
    setShowLocationPrompt(false);
    markSeenLocationPrompt();
  }

  function handleManualCity(loc: LocationState) {
    // Push straight into context so the feed reloads instantly for the new city…
    setLocation({ ...loc, enabled: true });
    // …and into the useLocation hook's own state so the sync effect above stays
    // consistent (otherwise the next GPS tick would clobber the choice). This
    // also persists it as a sticky manual pick that survives reloads.
    setManualLocation(loc);
  }

  // The notifications panel owns one history entry while it is open, so the
  // phone's Back (Android button, iOS Safari edge swipe, browser back) closes
  // the panel instead of leaving the app. Next's router copies its own state
  // into a pushState made with the current URL, so this is invisible to it.
  const panelEntryRef = useRef(false);
  useEffect(() => {
    if (!showNotifications || panelEntryRef.current) return;
    try {
      window.history.pushState({ ...(window.history.state ?? {}), novaPanel: 'notifications' }, '');
      panelEntryRef.current = true;
    } catch { /* history unavailable — the in-app close paths still work */ }
  }, [showNotifications]);
  useEffect(() => {
    const onPop = () => {
      if (!panelEntryRef.current) return;
      panelEntryRef.current = false;
      setShowNotifications(false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const closeNotifications = useCallback(() => {
    setShowNotifications(false);
    if (panelEntryRef.current) {
      panelEntryRef.current = false;
      try { window.history.back(); } catch { /* ignore */ }
    }
  }, []);

  // Which tabs have been rendered at least once. A tab joins the moment it is
  // opened, and Explore + Far Far Away also join in the background shortly
  // after launch, so their data is already loaded by the time they're tapped.
  const [mountedTabs, setMountedTabs] = useState<Set<Tab>>(() => new Set<Tab>(['feed']));
  const openTab = useCallback((tab: Tab) => {
    setActiveTab(tab);
    setMountedTabs(prev => (prev.has(tab) ? prev : new Set(prev).add(tab)));
  }, []);
  // Tapping the tab you are on takes you back to its top.
  const activeTabRef = useRef(activeTab);
  useEffect(() => { activeTabRef.current = activeTab; }, [activeTab]);
  const handleTabChange = useCallback((tab: Tab) => {
    if (tab === activeTabRef.current) {
      document.querySelector('.tab-layer-active .tab-content')?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    openTab(tab);
  }, [openTab]);
  const openers = useMemo(() => ({
    location: () => setShowLocationPrompt(true),
    city: () => setShowCityExplorer(true),
    notifications: () => setShowNotifications(true),
    auth: () => setShowAuth(true),
  }), []);

  const appVisible = state.hasOnboarded;
  useEffect(() => {
    if (!appVisible || !shouldPreload()) return;
    // One tab at a time, each in idle time and as a transition: React renders
    // a transition in interruptible slices, so a scroll or tap on the feed
    // always wins over the background work and nothing stutters.
    const timers: ReturnType<typeof setTimeout>[] = [];
    const idleIds: number[] = [];
    PRELOAD_TABS.forEach((tab, i) => {
      timers.push(setTimeout(() => {
        const run = () => startTransition(() => {
          setMountedTabs(prev => (prev.has(tab) ? prev : new Set(prev).add(tab)));
        });
        if ('requestIdleCallback' in window) idleIds.push(window.requestIdleCallback(run, { timeout: 2000 }));
        else run();
      }, PRELOAD_FIRST_MS + i * PRELOAD_GAP_MS));
    });
    return () => {
      timers.forEach(clearTimeout);
      if ('cancelIdleCallback' in window) idleIds.forEach(id => window.cancelIdleCallback(id));
    };
  }, [appVisible]);

  // Where a deep link or a tapped notification lands. The bundled app has no
  // server and no router to hand a path to, so URLs are resolved to app state
  // here: an event link opens the feed (which is where the event lives), a
  // ?tab= link selects that tab, and anything unrecognised falls back to the
  // feed rather than a blank screen.
  const handleNativeNavigate = useCallback((url: string) => {
    const TABS: Tab[] = ['feed', 'explore', 'faraway', 'groups', 'chat', 'profile'];
    let path = url, query = '';
    const q = url.indexOf('?');
    if (q !== -1) { path = url.slice(0, q); query = url.slice(q + 1); }

    const wanted = new URLSearchParams(query).get('tab');
    if (wanted && (TABS as string[]).includes(wanted)) {
      closeNotifications();
      openTab(wanted as Tab);
      return;
    }
    if (path.startsWith('/notifications')) { setShowNotifications(true); return; }
    closeNotifications();
    openTab('feed');
  }, [closeNotifications, openTab]);

  // The splash is an overlay ON TOP of the app rather than a screen in front of
  // it: the feed starts fetching (and location resolving) the moment the page
  // loads instead of after the intro finishes, so by the time the splash fades
  // the first posts are usually already there.
  const splash = !splashDone && <SplashScreen onComplete={handleSplashComplete} />;

  // Until this device's saved state has been read, `state` is the blank default
  // (hasOnboarded: false). Rendering from it would put the onboarding screen —
  // the welcome + consent step — in front of a returning user for a frame. Show
  // just the app background (under the splash) until we know who this is.
  if (!ready) return <><div style={{ position: 'fixed', inset: 0, background: '#0a0a0f' }} />{splash}</>;

  if (!state.hasOnboarded) return <>{<Onboarding onRequestLocation={requestLocation} locationGranted={permission === 'granted'} />}{splash}</>;

  const tabProps: Record<Tab, () => ReactNode> = {
    feed:    () => <Feed onOpenLocationPrompt={openers.location} onOpenCityExplorer={openers.city} onOpenNotifications={openers.notifications} locationPaused={paused} onUpdateLocation={requestLocation}
      // Known here but not yet mirrored into the context: still loading, or the
      // first request would go out for a guessed city and be thrown away.
      locationLoading={permission === 'loading' || (!!location?.city && location.enabled && !state.location?.city)} />,
    explore: () => <Explore />,
    faraway: () => <FarAway />,
    groups:  () => <Groups onOpenAuth={openers.auth} />,
    chat:    () => <Chat location={state.location} />,
    profile: () => <Profile onOpenAuth={openers.auth} />,
  };

  return (
    <>
    <div className="app-frame" style={{
      position: 'fixed', inset: 0, background: '#0a0a0f',
      display: 'flex', flexDirection: 'column', overflow: 'hidden',
      // Sit the app just below the status bar / notch using only the device's
      // own safe-area inset, so the top bar rides high without being jammed
      // against the edge. The bottom nav handles its own inset.
      paddingTop: 'env(safe-area-inset-top, 0px)',
    }}>
      {/* Tab content */}
      {/* Tabs stay mounted once opened (or pre-loaded), and are only hidden
          when inactive — so switching back is instant, keeps its scroll
          position and data, and the feed keeps refreshing in the background
          instead of starting over every time. */}
      <div style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
        {ALL_TABS.filter(tab => tab === activeTab || mountedTabs.has(tab)).map(tab => (
          <div
            key={tab}
            className={tab === activeTab ? 'tab-layer tab-layer-active' : 'tab-layer'}
            style={{ position: 'absolute', inset: 0, display: tab === activeTab ? 'block' : 'none' }}
            aria-hidden={tab !== activeTab}
          >
            <ErrorBoundary>{tabProps[tab]()}</ErrorBoundary>
          </div>
        ))}
      </div>

      <BottomNav active={activeTab} onChange={handleTabChange} />
      <ToastContainer />

      {/* Native OS behaviours (splash, status bar, Back, deep links). No-op on web. */}
      <NativeShell onNavigate={handleNativeNavigate} />

      {/* Notifications — opened from the header bell (Instagram-style) */}
      <AnimatePresence>
        {showNotifications && (
          // Slides in from the right edge and leaves the same way, whether it is
          // closed by the back arrow, a swipe right, or the phone's own Back.
          // Transparent on purpose: NotificationsTab paints the panel itself so
          // the screen underneath can show through while it's being swiped.
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'tween', duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className="fixed inset-0 z-40 overflow-hidden"
          >
            <NotificationsTab onClose={closeNotifications} />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Auth modal */}
      <AnimatePresence>
        {showAuth && <AuthModal onClose={() => setShowAuth(false)} />}
      </AnimatePresence>

      {/* City explorer */}
      <AnimatePresence>
        {showCityExplorer && (
          <CityExplorer
            currentCity={state.location?.city ?? ''}
            onSelectCity={handleManualCity}
            onClose={() => setShowCityExplorer(false)}
            onUseMyLocation={requestLocation}
            following={location?.live === true}
          />
        )}
      </AnimatePresence>

      {/* Location permission prompt */}
      <AnimatePresence>
        {showLocationPrompt && (
          <LocationPermissionPrompt onEnable={handleEnableLocation} onDismiss={handleDismissLocation} />
        )}
      </AnimatePresence>
    </div>
    {splash}
    </>
  );
}

export default function Page() {
  return (
    <LanguageProvider>
      <AuthProvider>
        <AppShell />
      </AuthProvider>
    </LanguageProvider>
  );
}
