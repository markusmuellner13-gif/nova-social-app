import { it, expect } from 'vitest';
import { storedCategories } from './eventsDb';

it('answers Restaurants from the food places too, and leaves other categories alone', () => {
  expect(storedCategories('restaurants')).toEqual(['restaurants', 'food']);
  expect(storedCategories('food')).toEqual(['food', 'restaurants']);
  expect(storedCategories('music')).toEqual(['music']);
});
