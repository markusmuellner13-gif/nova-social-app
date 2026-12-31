// How a post is kept in the database.
//
// A feed post carries a lot that every reader could work out for itself: an
// organiser's avatar address, zero likes, "not saved". Measured on the live
// table that was a third of every row, stored 29,000 times. With 100,000+ places
// to hold, only what is particular to a post is stored; the rest is put back on
// the way out. Rows written before this are complete posts and pass through.

import { makeUser, type ApiPost } from '@/lib/sources/shared';

/** `imageOf` is history: the picture was of that town, not of the event. */
export type StoredPost = Partial<ApiPost> & { id: string; o?: [name: string, domain?: string]; imageOf?: string };

const EMPTY = { likes: 0, comments: 0, saved: false, liked: false, isAIGenerated: false } as const;

export function packPost(post: ApiPost): StoredPost {
  const { user, distanceKm: _distance, ...rest } = post;
  void _distance; // relative to whoever searched; worked out again per reader
  const out: Record<string, unknown> = { ...rest };
  for (const [k, v] of Object.entries(EMPTY)) if (out[k] === v) delete out[k];
  for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === null || (out[k] === '' && k !== 'image')) delete out[k];
  if (user) {
    let domain: string | undefined;
    try { domain = new URL(user.avatar).searchParams.get('domain') ?? undefined; } catch { /* no avatar */ }
    const again = makeUser(user.name, domain);
    if (again.avatar === user.avatar && again.username === user.username && again.id === user.id) out.o = domain ? [user.name, domain] : [user.name];
    else out.user = user;
  }
  return out as StoredPost;
}

export function unpackPost(stored: StoredPost | ApiPost): ApiPost {
  const { o, imageOf, ...rest } = stored as StoredPost;
  if (imageOf) { rest.image = ''; delete rest.images; }
  return {
    ...EMPTY,
    caption: '', image: '', hashtags: [], timestamp: 0, isEvent: false,
    ...rest,
    user: rest.user ?? makeUser(o?.[0] ?? 'Nova', o?.[1]),
  } as ApiPost;
}
