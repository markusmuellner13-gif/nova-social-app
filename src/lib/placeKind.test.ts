import { describe, it, expect } from 'vitest';
import { kindOf, resolvePlace, parsePopulation } from './placeKind';

// Real Nominatim answers, measured 2026-12-28.
const vienna = { addresstype: 'city', address: { city: 'Vienna', country: 'Austria', country_code: 'at' }, extratags: { population: '2042036', linked_place: 'city' } };
const semmering = { addresstype: 'city', address: { city: 'Semmering', county: 'Bezirk Neunkirchen', state: 'Lower Austria', country: 'Austria', country_code: 'at' }, extratags: {} };
const baden = { addresstype: 'town', address: { town: 'Baden', county: 'Bezirk Baden' }, extratags: { population: '25000', linked_place: 'town' } };
const cortina = { addresstype: 'city', address: { city: "Cortina d'Ampezzo", county: 'Belluno' }, extratags: { population: '5339' } };
const manhattan = { addresstype: 'suburb', address: { suburb: 'Manhattan', city: 'New York', county: 'New York County' }, extratags: { population: '1694251', linked_place: 'suburb' } };
const lech = { addresstype: 'village', address: { village: 'Lech', county: 'Bezirk Bludenz' }, extratags: { population: '1605', linked_place: 'village' } };

describe('kindOf', () => {
  it('sizes real places correctly', () => {
    expect(kindOf(vienna)).toBe('metro');
    expect(kindOf(semmering)).toBe('village');   // `address.city` is set, yet ~600 people
    expect(kindOf(baden)).toBe('town');
    expect(kindOf(cortina)).toBe('village');
    expect(kindOf(manhattan)).toBe('metro');
    expect(kindOf(lech)).toBe('village');
  });
  it('still recognises a city without a population', () => {
    expect(kindOf({ address: { city: 'Springfield', suburb: 'Downtown', county: 'X' } })).toBe('metro');
  });
});

describe('resolvePlace', () => {
  it('takes the municipality name and keeps the hamlet as the area', () => {
    const p = resolvePlace(
      { address: { village: 'Sankt Jakob am Arlberg', county: 'Bezirk Landeck', country: 'Austria', country_code: 'at' } },
      { addresstype: 'village', address: { village: 'Sankt Anton am Arlberg' }, extratags: { population: '2869' } },
    );
    expect(p).toMatchObject({ city: 'Sankt Anton am Arlberg', area: 'Sankt Jakob am Arlberg', kind: 'village', countryCode: 'AT', localKm: 16 });
  });
  it('names the city, not the borough', () => {
    expect(resolvePlace({ address: { neighbourhood: 'Times Square', suburb: 'Manhattan', city: 'New York' } }, manhattan))
      .toMatchObject({ city: 'New York', area: 'Manhattan', kind: 'metro' });
  });
  it('returns null at sea', () => {
    expect(resolvePlace({ address: {} })).toBeNull();
  });
});

it('parses population formats', () => {
  expect(parsePopulation('25 000')).toBe(25000);
  expect(parsePopulation('25,000')).toBe(25000);
  expect(parsePopulation(undefined)).toBeNull();
});

describe('area names', () => {
  it('drops land-registry wording and areas that only repeat the town', () => {
    const at = (suburb: string) => resolvePlace({ address: { ...semmering.address, suburb } }, semmering)?.area;
    expect(at('Katastralgemeinde Kurort Semmering')).toBeUndefined();
    expect(at('Katastralgemeinde Dürnstein')).toBe('Dürnstein');
    expect(at('Innere Stadt')).toBe('Innere Stadt');
  });
});
