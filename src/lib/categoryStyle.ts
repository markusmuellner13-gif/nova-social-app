import type { Category } from '@/types';

// One colour and one emoji per category, shared by both maps so a pin looks the
// same on the globe and in navigation.

export const CATEGORY_COLOR: Record<Category, string> = {
  travel: '#3b82f6', food: '#f97316', fashion: '#ec4899', sports: '#22c55e', art: '#a855f7',
  tech: '#06b6d4', fitness: '#ef4444', music: '#8b5cf6', pets: '#f59e0b', lifestyle: '#10b981',
  events: '#f43f5e', sightseeing: '#14b8a6', shops: '#d946ef', venues: '#f43f5e',
  community: '#14b8a6', restaurants: '#fb923c', hotels: '#60a5fa', rentals: '#34d399',
  outdoors: '#16a34a', snow: '#38bdf8',
};

export const CATEGORY_EMOJI: Record<Category, string> = {
  travel: '✈️', food: '🍕', fashion: '👗', sports: '⚽', art: '🎨', tech: '💻', fitness: '💪',
  music: '🎵', pets: '🐾', lifestyle: '🌟', events: '🎉', sightseeing: '🏛️', shops: '🛍️',
  venues: '🎭', community: '🤝', restaurants: '🍽️', hotels: '🏨', rentals: '🚲',
  outdoors: '🏞️', snow: '⛷️',
};
