'use client';

import { apiUrl } from '@/lib/apiBase';
import { resolvePlace, type NominatimPlace, type ResolvedPlace } from '@/lib/placeKind';

/** Name the place at these coordinates, or null when nobody could answer. */
export async function lookupPlace(lat: number, lng: number): Promise<ResolvedPlace | null> {
  try {
    const res = await fetch(apiUrl(`/api/geocode?lat=${lat.toFixed(3)}&lng=${lng.toFixed(3)}`), {
      signal: AbortSignal.timeout(12_000),
    });
    if (res.ok) {
      const { place } = await res.json() as { place?: ResolvedPlace | null };
      if (place?.city) return place;
    }
  } catch { /* our server is unreachable or slow — ask OpenStreetMap directly */ }
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}&format=jsonv2&extratags=1&zoom=16&accept-language=en`,
      { signal: AbortSignal.timeout(6000) },
    );
    if (res.ok) return resolvePlace(await res.json() as NominatimPlace);
  } catch { /* offline */ }
  return null;
}
