// Is it ski season where the user is? Hemisphere-aware, and never in the
// tropics. Pure: the feed, the chips and the ingest sweep all ask it.

/** Mid-latitudes and up. High ski resorts exist from ~27° (Himalaya, Andes). */
const MIN_SNOW_LAT = 27;

export function canHaveSnow(lat: number | undefined): boolean {
  return typeof lat === 'number' && Number.isFinite(lat) && Math.abs(lat) >= MIN_SNOW_LAT;
}

export function isSnowSeason(lat: number | undefined, date = new Date()): boolean {
  if (!canHaveSnow(lat)) return false;
  const m = date.getMonth();   // 0 = January
  return (lat as number) > 0 ? m >= 10 || m <= 3 : m >= 5 && m <= 9;
}
