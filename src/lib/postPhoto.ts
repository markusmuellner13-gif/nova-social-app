// Which picture a post shows, and what has to be said about it.
//
//   1. its own photo;
//   2. the real place from above, cut out of official aerial photography
//      (lib/aerial) — for anything with an exact pin inside a covered country;
//   3. nothing: the designed cover, which is plainly not a photograph.

import { aerialPath, type AerialSubject } from '@/lib/aerial/providers';

/** The aerial picture that stands in when a post has no photo or it is gone. */
export function aerialOf(post: AerialSubject): string {
  return aerialPath(post) ?? '';
}

/** The one address a small thumbnail should show; '' = the designed cover. */
export function photoOf(post: AerialSubject & { image?: string }): string {
  return post.image || aerialOf(post);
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
