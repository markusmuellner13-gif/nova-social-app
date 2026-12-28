import { expect, it } from 'vitest';
import { isAdultOnly, withoutAdultOnly } from './adultOnly';

it.each(['Cinema Erotic', 'strip club:rose my club', 'Miami Male Revue', 'Erotikmarkt', 'Sexmuseum', 'Swingerclub Oase'])('%s is left out', n => expect(isAdultOnly(n)).toBe(true));
it.each(['Steve Turre Sextet', '4th Symposium on Sex Therapy', 'Strip me naked - Folk, Blues', '24. Nudelsprint', 'Essex Museum', 'Cinema Paradiso', undefined, ''])('%s stays', n => expect(isAdultOnly(n)).toBe(false));

it('cleans a list that was cached before the filter knew the name', () => {
  const posts = [{ title: 'Cinema Erotic' }, { title: 'Kammeroper' }, { title: 'Bar', user: { name: 'Strip Club X' } }, null];
  expect(withoutAdultOnly(posts)).toEqual([{ title: 'Kammeroper' }, null]);
});
