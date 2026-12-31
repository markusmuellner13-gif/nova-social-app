export interface User {
  id: string;
  name: string;
  username: string;
  avatar: string;
  bio: string;
  followers: number;
  following: number;
  posts: number;
  verified?: boolean;
}

export type Category =
  | 'travel'
  | 'food'
  | 'fashion'
  | 'sports'
  | 'art'
  | 'tech'
  | 'fitness'
  | 'music'
  | 'pets'
  | 'lifestyle'
  | 'events'
  | 'sightseeing'
  | 'shops'
  | 'venues'
  | 'community'
  | 'restaurants'
  | 'hotels'
  | 'rentals'
  | 'outdoors'
  | 'snow';

export interface PostLocation {
  name: string;
  lat: number;
  lng: number;
}

export interface Post {
  id: string;
  user: User;
  image: string;
  // Optional extra photos for a swipeable gallery (e.g. several real Wikimedia
  // photos of a landmark). When absent or length<=1, the post shows just `image`.
  images?: string[];
  /** Only on posts saved before 2027: `image` shows this town, so it is not shown. */
  imageOf?: string;
  // The event's REAL name, as published by the source (Ticketmaster `name`,
  // Eventbrite `name`, SeatGeek `title`, JSON-LD `name`…). Optional only for
  // back-compat with rows written before it existed; render it through
  // `postTitle()` in src/lib/postTitle.ts, never directly.
  title?: string;
  caption: string;
  likes: number;
  comments: number;
  category: Category;
  hashtags: string[];
  timestamp: number;
  location?: PostLocation;
  saved: boolean;
  liked: boolean;
  isEvent?: boolean;
  isAIGenerated?: boolean;
  isSponsored?: boolean;
  eventDate?: string;
  eventDateRaw?: string;
  eventVenue?: string;
  eventUrl?: string;
  organizer?: string;
  price?: string;
  sponsoredCta?: string;
  distanceKm?: number;
}

export interface Comment {
  id: string;
  user: User;
  text: string;
  timestamp: number;
  likes: number;
}

export interface Story {
  id: string;
  user: User;
  seen: boolean;
  image: string;
}

export interface UserPreferences {
  travel: number;
  food: number;
  fashion: number;
  sports: number;
  art: number;
  tech: number;
  fitness: number;
  music: number;
  pets: number;
  lifestyle: number;
  events: number;
  sightseeing: number;
  shops: number;
  venues: number;
  community: number;
  restaurants: number;
  hotels: number;
  rentals: number;
  outdoors: number;
  snow: number;
}

export interface NovaNotification {
  id: string;
  user: User;
  type: 'like' | 'comment' | 'follow' | 'mention' | 'ai_suggestion' | 'event';
  postImage?: string;
  text: string;
  timestamp: number;
  read: boolean;
  postId?: string;
  // Full snapshot of the real feed post the notification points at, so tapping
  // it can open the post even after the live feed has moved on.
  post?: Post;
}

export interface AIProfile {
  categoryEngagement: Partial<Record<Category, number>>;
  totalInteractions: number;
  lastActive: number;
  sessionCount: number;
}

export interface Toast {
  id: string;
  message: string;
  type: 'success' | 'info' | 'error';
  icon?: string;
}

export interface LocationState {
  lat: number;
  lng: number;
  city: string;
  country: string;
  countryCode: string;
  enabled: boolean;
  // Administrative district the city belongs to (county / Bezirk / Landkreis /
  // département / provincia …). Used to frame the feed by area rather than a raw
  // radius, so e.g. Baden surfaces its whole district (Pfaffstätten, Bad Vöslau,
  // Traiskirchen…) but not the separate big city next door (Vienna).
  district?: string;
  // How far (km) counts as "local" for this place — adapts to whether the
  // resolved place is a metropolis or a small town/district. Worldwide-safe.
  localKm?: number;
  // Metropolis, town or village (src/lib/placeKind.ts). A village bundles its
  // neighbouring villages into "here" so there is something to show.
  kind?: 'metro' | 'town' | 'village';
  // The neighbourhood / suburb the user is standing in right now ("Neubau",
  // "Kreuzberg", "Shibuya"). Only set from a real reverse geocode of a GPS fix.
  area?: string;
  // Fix accuracy in metres, when the device reported one.
  accuracy?: number;
  // True while this position is being kept current by a live GPS watch (as
  // opposed to a cached fix or a city picked by hand).
  live?: boolean;
}

export interface Reminder {
  postId: string;
  title: string;
  venue: string;
  eventDateRaw: string;
  minutesBefore: number; // 1440 = 1 day before, 60 = 1 hour before
}

export interface AppPersistedState {
  preferences: UserPreferences;
  likedPosts: string[];
  savedPosts: string[];
  // Full snapshots of every post the user liked/saved/marked going — feed
  // posts are ephemeral (live API data), so the profile tab needs its own
  // copies to show them after the app is reopened
  interactionPosts: Post[];
  followedUsers: string[];
  seenStories: string[];
  goingPosts: string[];
  reminders: Reminder[];
  hasOnboarded: boolean;
  aiProfile: AIProfile;
  notifications: NovaNotification[];
  location: LocationState | null;
  locationEnabled: boolean;
  hasSeenLocationPrompt: boolean;
}
