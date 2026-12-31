// Asking Wikidata, the free encyclopedia's fact base (CC0), about real places.
// No key, no cost; it asks for a named client and patience in return.

import { isFromAbove } from '@/lib/postPhoto';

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
  /\.jpe?g$/i.test(file) && !isFromAbove(file) && !/\b(?:map|karte|locator|logo|wappen|coat[ _]of[ _]arms|flag|plan|drawing|diagram|scan|stamp|engraving|painting|postcard|ansichtskarte|gem[aä]lde|kupferstich|merian|portrait|siegel|grab|grave|schild|sign|document|urkunde|newspaper|coa|flagge|vlajka|znak|erb|blason|drapeau|escudo|bandera|stemma|bandiera|bras[aã]o|bandeira|herb|flaga|vlag|gemeentewapen|c[ií]mer|z[aá]szl[oó]|s[ií]rja|placa|planta|grabst\w+|1[5-8]\d\d|19[0-6]\d)\b/i.test(file.replace(/_/g, ' '));

const fileOf = (url: string) => decodeURIComponent(url.split('/').pop() ?? '').replace(/_/g, ' ');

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
