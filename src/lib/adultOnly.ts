// Nova is open to anyone from 14. OpenStreetMap files a strip club under
// "nightclub" and a sex cinema under "cinema", and ticket sites sell stripper
// shows as "events", so they are recognised by name and left out everywhere.
// Talks, therapy, museums' book launches and "Sextet" are none of that.
const ADULT_ONLY = /(?<![\p{L}])(?:erotic|erotik\p{L}*|er[oó]tic[oa]s?|[eé]rotique|porn\p{L}*|sex[ -]?(?:shop|kino|cinema|club|party|show|museum)|sexmuseum|strip[ -]?(?:club|lokal|bar|show|tease)|striptease|strippers?|male revue|bordell|laufhaus|brothel|escort (?:service|agency)|swinger\p{L}*|peep[ -]?show|lap[ -]?dance|table[ -]?dance|adult (?:cinema|store|shop|entertainment)|gentlem[ae]n'?s club)(?![\p{L}])/iu;

export function isAdultOnly(...names: (string | null | undefined)[]): boolean {
  return names.some(n => Boolean(n) && ADULT_ONLY.test(n as string));
}

/** For lists that were cached before a name was known to be adult. */
export function withoutAdultOnly<T>(posts: T[]): T[] {
  return posts.filter(p => {
    const { title, organizer, user } = (p ?? {}) as { title?: string; organizer?: string; user?: { name?: string } };
    return !isAdultOnly(title, organizer, user?.name);
  });
}
