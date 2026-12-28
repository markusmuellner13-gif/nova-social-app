// Asking Wikidata, the free encyclopedia's fact base (CC0), about real places.
// No key, no cost; it asks for a named client and patience in return.

const ENDPOINT = 'https://query.wikidata.org/sparql';
const UA = 'NovaBot/1.0 (+https://nova-phi-liart.vercel.app)';

type Binding = Record<string, { value: string }>;

export async function sparql(query: string, timeoutMs: number): Promise<Binding[]> {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json', 'User-Agent': UA },
    body: `query=${encodeURIComponent(query)}`,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`wikidata ${res.status}`);
  return ((await res.json()) as { results: { bindings: Binding[] } }).results.bindings;
}

/** A photo on Wikimedia Commons, by file name, at a size a phone can use. */
export function commonsPhoto(file: string): string {
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file.replace(/ /g, '_'))}?width=1280`;
}

export const isPhotoFile = (file: string): boolean =>
  /\.jpe?g$/i.test(file) && !/\b(?:map|karte|locator|logo|wappen|coat[ _]of[ _]arms|flag|plan|drawing|diagram|scan|stamp|engraving|painting|postcard|ansichtskarte|gem[aä]lde|kupferstich|merian|portrait|siegel|grab|grave|schild|sign|document|urkunde|newspaper|coa|flagge|vlajka|znak|erb|blason|drapeau|escudo|bandera|stemma|bandiera|bras[aã]o|bandeira|herb|flaga|vlag|gemeentewapen|c[ií]mer|z[aá]szl[oó]|s[ií]rja|placa|planta|grabst\w+|1[5-8]\d\d|19[0-6]\d)\b/i.test(file.replace(/_/g, ' '));

const fileOf = (url: string) => decodeURIComponent(url.split('/').pop() ?? '').replace(/_/g, ' ');

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const PHOTOS_PER_TOWN = 5;

/** The photos in a list of files that say, by name, that they show this town. */
export function photosOfTown(files: string[], town: string): string[] {
  const name = fold(town.replace(/\s*[(,].*$/, ''));
  if (name.length < 3) return [];
  const isIt = (f: string) => ` ${fold(f).replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(` ${name.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `);
  return files.filter(f => isPhotoFile(f) && isIt(f));
}

/** The files used in Wikipedia articles, 50 articles per question. */
async function filesInArticles(articles: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const byWiki = new Map<string, string[]>();
  for (const a of articles) {
    const m = /^https:\/\/([a-z-]+\.wikipedia\.org)\/wiki\/(.+)$/.exec(a);
    if (m) (byWiki.get(m[1]) ?? byWiki.set(m[1], []).get(m[1])!).push(decodeURIComponent(m[2]).replace(/_/g, ' '));
  }
  await Promise.all([...byWiki].map(async ([host, titles]) => {
    const q = new URLSearchParams({ action: 'query', prop: 'images', imlimit: 'max', format: 'json', formatversion: '2', titles: titles.slice(0, 50).join('|') });
    try {
      const res = await fetch(`https://${host}/w/api.php?${q}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8_000) });
      if (!res.ok) return;
      const data = (await res.json()) as { query?: { pages?: { title: string; images?: { title: string }[] }[] } };
      for (const p of data.query?.pages ?? []) {
        out.set(`https://${host}/wiki/${p.title}`, (p.images ?? []).map(i => i.title.replace(/^[^:]+:/, '')));
      }
    } catch { /* the town's main photo will do */ }
  }));
  return out;
}

/**
 * Website → photos of that town: the one Wikidata names, then others from its
 * Wikipedia article whose file name says they show it. Null when Wikidata could
 * not be asked.
 */
export async function townPhotos(websites: string[]): Promise<Map<string, string[]> | null> {
  const safe = websites.filter(w => /^https?:\/\/[^\s<>"{}|\\^`]+$/.test(w)).slice(0, 120);
  if (safe.length === 0) return new Map();
  try {
    const p = 'http://www.wikidata.org/prop/direct/';
    const rows = await sparql(
      `SELECT ?w ?p ?a WHERE { VALUES ?w { ${safe.map(w => `<${w}>`).join(' ')} } ?i <${p}P856> ?w ; <${p}P625> ?c ; <${p}P18> ?p . OPTIONAL { ?i <${p}P17>/<${p}P37>/<${p}P424> ?l . BIND(IRI(CONCAT("https://", ?l, ".wikipedia.org/")) AS ?wiki) ?a <http://schema.org/about> ?i ; <http://schema.org/isPartOf> ?wiki } }`, 20_000);
    const main = new Map<string, string>(), article = new Map<string, string>();
    for (const r of rows) {
      const file = fileOf(r.p.value);
      if (isPhotoFile(file) && !main.has(r.w.value)) main.set(r.w.value, file);
      if (r.a && !article.has(r.w.value)) article.set(r.w.value, r.a.value);
    }
    const files = await filesInArticles([...new Set(article.values())]);
    const out = new Map<string, string[]>();
    for (const w of safe) {
      const title = article.get(w) && decodeURIComponent(article.get(w)!).replace(/_/g, ' ');
      const more = title ? photosOfTown(files.get(title) ?? [], title.split('/wiki/')[1]) : [];
      const all = [...new Set([main.get(w), ...more].filter((f): f is string => Boolean(f)))].slice(0, PHOTOS_PER_TOWN);
      if (all.length) out.set(w, all);
    }
    return out;
  } catch { return null; }
}

export interface PlaceFacts {
  qid: string;
  title: string;
  localTitle?: string;
  about?: string;
  town?: string;
  country?: string;
  website?: string;
  since?: number;
  elevation?: number;
  wikipedia?: string;
  lat?: number;
  lng?: number;
  image?: string;
  gone: boolean;
}

/** The facts for a batch of places (≤ 400 at a time). Throws when unanswered. */
export async function placeFacts(qids: string[], timeoutMs = 50_000): Promise<Map<string, PlaceFacts>> {
  const p = 'http://www.wikidata.org/prop/direct/';
  const rows = await sparql(`
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> PREFIX schema: <http://schema.org/>
SELECT ?i ?k ?v WHERE { VALUES ?i { ${qids.map(q => `<http://www.wikidata.org/entity/${q}>`).join(' ')} }
 { ?i rdfs:label ?v FILTER(LANG(?v) IN ("en","mul","de","fr","es","it","pt","nl","pl","cs","sv","ja")) BIND(LANG(?v) AS ?k) }
 UNION { ?i schema:description ?v FILTER(LANG(?v)="en") BIND("about" AS ?k) }
 UNION { ?i <${p}P131> ?t . ?t rdfs:label ?v FILTER(LANG(?v) IN ("en","mul")) BIND("town" AS ?k) }
 UNION { ?i <${p}P17> ?t . ?t rdfs:label ?v FILTER(LANG(?v)="en") BIND("country" AS ?k) }
 UNION { ?i <${p}P856> ?v BIND("web" AS ?k) } UNION { ?i <${p}P571> ?v BIND("since" AS ?k) }
 UNION { ?i <${p}P2044> ?v BIND("elev" AS ?k) } UNION { ?i <${p}P625> ?v BIND("at" AS ?k) } UNION { ?i <${p}P18> ?v BIND("img" AS ?k) }
 UNION { ?i <${p}P576>|<${p}P3999>|<${p}P5816>/<${p}P279>* ?v FILTER(isLiteral(?v) || ?v IN (<http://www.wikidata.org/entity/Q56556915>, <http://www.wikidata.org/entity/Q19860854>)) BIND("gone" AS ?k) }
 UNION { ?v schema:about ?i ; schema:isPartOf <https://en.wikipedia.org/> BIND("wiki" AS ?k) } }`, timeoutMs);

  const raw = new Map<string, Record<string, string>>();
  for (const r of rows) {
    const qid = r.i.value.split('/').pop()!;
    const o = raw.get(qid) ?? raw.set(qid, {}).get(qid)!;
    o[r.k.value] ??= r.v.value;
  }
  const out = new Map<string, PlaceFacts>();
  for (const [qid, o] of raw) {
    const local = o.mul ?? o.de ?? o.fr ?? o.es ?? o.it ?? o.pt ?? o.nl ?? o.pl ?? o.cs ?? o.sv ?? o.ja;
    const title = o.en ?? local;
    if (!title) continue;
    const at = /Point\(([-\d.eE]+) ([-\d.eE]+)\)/i.exec(o.at ?? '');
    const year = /^(-?)0*(\d{1,4})-/.exec(o.since ?? '');
    const elev = Math.round(Number(o.elev));
    out.set(qid, {
      qid, title, localTitle: local && local !== title ? local : undefined,
      about: o.about, town: o.town, country: o.country, wikipedia: o.wiki,
      website: /^https?:\/\//.test(o.web ?? '') ? o.web : undefined,
      since: year && !year[1] && +year[2] > 0 ? +year[2] : undefined,
      elevation: Number.isFinite(elev) && elev > 0 && elev < 9000 ? elev : undefined,
      lat: at ? +at[2] : undefined, lng: at ? +at[1] : undefined,
      image: o.img ? fileOf(o.img) : undefined,
      gone: Boolean(o.gone),
    });
  }
  return out;
}
