// Which picture a post shows, and what has to be said about it.
//
//   1. its own photo: the event's poster, the place as you would see it there;
//   2. nothing: the designed cover, which is plainly not a photograph.
//
// There used to be two stand-ins in between, a cut-out of official aerial
// photography and a photo of the town. Both showed roofs and streets instead of
// the thing itself, on card after card. Neither may come back.

/** File names that say the picture was taken from a plane or a satellite. */
const FROM_ABOVE = new RegExp(
  String.raw`satellit|satelite|landsat|sentinel-?2|copernicus|orthopho|orthofoto|ortofoto|google ?earth|from space|seen from the iss|\biss\d{3}|\bsts\d{2,3}-|`
  + String.raw`\baerial|luftbild|luftaufnahme|flugaufnahme|flugbild|luftfoto|luchtfoto|flygfoto|flyfoto|ilmakuva|vues? a[eé]rienne|photo a[eé]rienne|vista a[eé]rea|foto a[eé]rea|veduta aerea|leteck[yýeéa]|z lotu ptaka|birds?[- ]eye`, 'i');

export function isFromAbove(url: string): boolean {
  let name = url;
  try { name = decodeURIComponent(new URL(url).pathname); } catch { /* judged as it stands */ }
  return FROM_ABOVE.test(name.normalize('NFC').replace(/[_+]/g, ' '));
}

/** "https://example.at/": some pages name their own address as their picture. */
export function isBareAddress(url: string): boolean {
  return /^https?:\/\/[^/]+\/?$/.test(url);
}

interface Pictured { image?: string; imageOf?: string }

/**
 * The photo of the post itself; '' = the designed cover. Posts saved on a phone or
 * in a cache before the stand-ins went still carry one (`imageOf`: the town).
 */
export function photoOf(post: Pictured): string {
  return !post.image || post.imageOf || isFromAbove(post.image) || isBareAddress(post.image) ? '' : post.image;
}

/** Posts with a photo first, both halves in the order they came. */
export function photosFirst<T extends Pictured>(posts: T[]): T[] {
  return [...posts.filter(p => photoOf(p)), ...posts.filter(p => !photoOf(p))];
}

/**
 * The page of a Wikimedia Commons photo, which names its photographer and
 * licence. Null for a picture from anywhere else.
 */
export function commonsPage(image: string | undefined): string | null {
  if (!image) return null;
  let u: URL;
  try { u = new URL(image); } catch { return null; }
  let file: string | undefined;
  if (u.hostname === 'commons.wikimedia.org') file = /Special:FilePath\/(.+)$/.exec(u.pathname)?.[1];
  else if (u.hostname === 'upload.wikimedia.org') file = /^\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/]+)/.exec(u.pathname)?.[1];
  return file ? `https://commons.wikimedia.org/wiki/File:${file}` : null;
}
