import { expect, it } from 'vitest';
import { isAdultOnly } from './adultOnly';

it.each(['Cinema Erotic', 'strip club:rose my club', 'Miami Male Revue', 'Erotikmarkt', 'Sexmuseum', 'Swingerclub Oase'])('%s is left out', n => expect(isAdultOnly(n)).toBe(true));
it.each(['Steve Turre Sextet', '4th Symposium on Sex Therapy', 'Strip me naked - Folk, Blues', '24. Nudelsprint', 'Essex Museum', 'Cinema Paradiso', undefined, ''])('%s stays', n => expect(isAdultOnly(n)).toBe(false));
