// What kind of thing is this listing — and is it something to go to at all?
//
// A town's calendar mixes the summer festival with bin collection day and the
// council's budget meeting. The first list below throws out what nobody goes to
// for fun; the second gives the learning classifier a place to start from.

import { features, OnlineModel, type StoredModel } from './model';
import { fold } from './dates';

// Matched against accent-free lower case, so "Müll" is "mull".
const NOT_AN_EVENT = new RegExp([
  // rubbish and services
  'mull(?:abfuhr|tonne|sack|kalender)?\\b', 'restmull', 'sperrmull', 'altpapier', 'altstoff', 'gelbe[rn]? sack', 'biotonne', 'bioabfall', 'biomull', 'abfuhr', 'abfall', 'problemstoff', 'papiertonne', 'grunschnitt', 'altglas', 'hausabfall',
  'waste collection', 'trash', 'garbage', 'recycling (?:pick|coll|day)', 'raccolta (?:rifiuti|differenziata)', 'dechet', 'ordures', 'encombrants', 'afval', 'odpad', 'hulladek', 'rauchfang', 'kehrtermin', 'wasserzahler', 'zahlerables', 'odber odpadu', 'svoz', 'odbior', 'oud papier', 'inzameling',
  'papier$', '^sklo$', 'plasty', 'komunal\\b', 'kovove obaly', 'separovan', 'triedeny', '^zber\\b', 'vyvoz', 'residuos', 'basura', 'recogida', 'lixo\\b', 'coleta seletiva', 'avfall', '\\bsopor', 'affald', 'wertstoff', 'raccolta', 'bulk pick', 'brush pick', 'leaf collection',
  // government
  'formannskap', 'seance (?:ordinaire |extraordinaire )?du conseil', 'sedint[ae]', 'tanacsules', 'testuleti', 'obecne zastupitel', 'achiziti', '\\bcourt$', 'municipal court', 'tribunal', 'strategic plan', 'budget',
  // A carnival "Prunksitzung" is a party; every other Sitzung is a meeting.
  '(?<!prunk|faschings?|fasching|karnevals?|karneval|kappen|narren|fremden|kostum|damen|weiber|kinder|herren|gala)sitzung', 'hauptversammlung', 'generalversammlung', 'mitgliederversammlung', 'assemblee generale', 'abstimmung', 'wahlgang', 'wahlen\\b', 'elezion', 'voting', 'verkiezing', 'wybory', 'zasedani', 'valna hromada', 'gemeindeversammlung', 'assemblee communale', 'raadsvergadering', 'council$', 'council (?:work|session|retreat|agenda)', 'gemeinderat', 'gemeindevorstand', 'stadtrat', 'ausschuss', 'burgerversammlung', 'kundmachung', 'verordnung', 'bekanntmachung', 'ausschreibung', 'council meeting', 'city council', 'town council', 'board of', 'board meeting', 'committee', 'commission meeting', 'planning (?:board|commission)', 'zoning', 'public hearing', 'work session', 'consiglio comunale', 'conseil municipal', 'pleno (?:ordinario|municipal|extraordinario)', 'gemeenteraad', 'zastupitelstv', 'sesja rady', 'onkormanyzat', 'kommunestyre', 'fullmaktige',
  'wahltag', 'volksbegehren', 'election day', 'primary election', 'early voting',
  // offices, doctors, appointments
  'sprechstunde', 'spreekuur', 'consulenza', 'permanence', 'guardia medica', 'continuita assistenziale', 'farmacia', 'pharmacie de garde', 'prerusenie', 'vypadok', 'elektrin', 'wylacz', 'prad[u]? ', 'przerw[ay]', 'dyzur', 'sprechtag', 'amtstag', 'amtsstunden', 'burgerservice', 'parteienverkehr', 'offnungszeit', 'geschlossen', 'office closed', 'offices closed', 'city hall closed', 'closed for', 'holiday closure', 'notdienst', 'arztedienst', 'bereitschaft', 'apotheke', 'mutterberatung', 'rechtsberatung', 'steuerberatung', 'bauverhandlung', 'bausprechtag', 'blutspend', 'blood drive', 'donazione sangue', 'don du sang', 'zahnarzt', 'tierarzt', 'schutzimpf', 'impfaktion', 'impftermin', 'vaccination', 'ordination',
  // church routine, school terms, funerals
  'begrabnis', 'verabschiedung', 'trauerfeier', 'funeral', 'schulbeginn', 'schulferien', 'weihnachtsferien', 'semesterferien', 'no school', 'schulfrei', 'weiterbildungstag', 'spring break', 'winter break',
  // deadlines and notices
  'anmeldeschluss', 'einreichfrist', 'deadline', 'plazo de', 'licitacion', 'przetarg', 'stellenangebot', 'stellenausschreibung', 'job (?:opening|offer)', 'bando di', 'strassensperre', 'sperre\\b', 'interruzione', 'limitazion', 'qualita dell.aria', 'accordo territoriale', 'allerta', 'odstavk', 'poplat', 'vodne', 'corte de (?:agua|luz|trafico)', 'coupure', 'enquete publique', 'road closure', 'stromabschaltung', 'probealarm', 'zivilschutz',
  // paperwork that towns post with a date on it
  'rechnungsabschluss', 'voranschlag', 'festlegung', 'risikogebiet', 'fundsache', 'fundamt', 'fundschlussel', 'kaufvertrag', 'widmung', 'flachenwidmung', 'jagdpacht', 'jahresabschluss (?:20|der gemeinde)', 'tierseuche', 'avviso', 'graduatori', 'obwieszczen', 'ogloszeni', 'zawiadomien', 'oznameni', 'bekendmaking', 'informace', 'harmonogram',
  // adverts for the website's own maker
  'gem2go', 'gemdat', 'psc fachmesse', 'stadtetag', 'kommunalmesse',
  // site furniture
  'alle anzeigen', 'show all', 'wybierz', 'vyberte', 'seleccion[ae] ', 'selectionne[rz]', 'kies een', 'select (?:a|an|your) ', 'choose (?:a|an|your) ',
  'veranstaltungskalender', 'terminkalender', '^avvisi', '^uvod', '^home$', 'homepage', 'startseite',
  'cookie', 'datenschutz', 'impressum', 'newsletter', 'read more', 'mehr erfahren', 'weiterlesen', 'aushang', 'protokoll', 'fotogaler', 'photo gallery', 'pocasi', 'aktualit', 'wetter$', 'webcam', 'sirenentest', 'kontejner', 'candidature', 'consultation', 'drobeckova', 'breadcrumb', 'pokaz liste', 'nuvoloso', 'galileo corporation', '^undefined$',
  // works and jobs
  'vystavba (?:chodnik|kanalizac|vodovod)', 'rekonstrukce (?:chodnik|silnic|mostu|komunikac)', 'branch manager', 'campground attendant',
].map(w => `\\b(?:\\p{L}*)${w}`).join('|'), 'u');

// Too short or too common inside other words to match anywhere but alone.
const NOT_AN_EVENT_WORD = /(?:^|[^\p{L}])(?:fund|funde|fallig|edikt|avis|arrete|tari|imu|orari|horaires|travaux|volby|volebni|voliti|permits?|minutes|agenda|notice|elections?|elecciones|vergadering|urlaub|vitr|dest|snih|zavreno|chiuso|ferme|cerrado)(?![\p{L}])/u;
const ADDRESS = /https?:|www\.|\S@\S|\.(?:com|at|de|ch|it|cz|fr|org)\/|\bemail protected\b|\p{L}(?:weg|straat|laan|strasse|gasse|kade|dijk) \d+/u;

// Every weekday in the languages the scout meets, from the platform itself.
const DAY_WORDS = new Set<string>();
for (const locale of ['en', 'de', 'it', 'fr', 'es', 'pt', 'nl', 'pl', 'cs', 'sk', 'sl', 'hr', 'hu', 'ro', 'sv', 'nb', 'da', 'fi', 'et', 'lv', 'lt', 'tr', 'el', 'bg', 'ru', 'uk', 'sr', 'ca', 'eu', 'is', 'ja', 'ko', 'zh']) {
  for (const weekday of ['long', 'short'] as const) {
    const f = new Intl.DateTimeFormat(locale, { weekday, timeZone: 'UTC' });
    for (let d = 4; d < 11; d++) DAY_WORDS.add(fold(f.format(new Date(Date.UTC(2026, 0, d)))).replace(/\.$/, ''));
  }
}
for (const w of ['oggi', 'domani', 'heute', 'morgen', 'dnes', 'zitra', 'hoy', 'manana', 'demain', 'dzis', 'jutro', 'vandaag', 'today', 'tomorrow', 'idag', 'danas', 'ma']) DAY_WORDS.add(w);

// …and every month: "Gennaio 2027" is a heading.
for (const locale of ['en', 'de', 'it', 'fr', 'es', 'pt', 'nl', 'pl', 'cs', 'sk', 'sl', 'hr', 'hu', 'ro', 'sv', 'nb', 'da', 'fi', 'et', 'lv', 'lt', 'tr', 'el', 'bg', 'ru', 'uk', 'sr', 'ca', 'eu', 'is']) {
  for (const opts of [{ month: 'long' }, { month: 'short' }, { month: 'long', day: 'numeric' }] as const) {
    const f = new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' });
    for (let m = 0; m < 12; m++) {
      const part = f.formatToParts(new Date(Date.UTC(2026, m, 1))).find(p => p.type === 'month');
      if (part) DAY_WORDS.add(fold(part.value).replace(/\.$/, ''));
    }
  }
}

/** Is there anything here besides names of days and months, and numbers? */
export function isOnlyDayWords(text: string): boolean {
  return fold(text).split(/[^\p{L}]+/u).filter(Boolean).every(w => DAY_WORDS.has(w));
}

// Names of plain days. As a title they mean "there is nothing on, it's a holiday".
const JUST_A_DAY = /^(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|monday|tuesday|wednesday|thursday|friday|saturday|sunday|neujahr|neujahrstag|silvester|weihnachten|christtag|stefanitag|heilige drei konige|karfreitag|ostersonntag|ostermontag|christi himmelfahrt|pfingstmontag|pfingstsonntag|fronleichnam|staatsfeiertag|nationalfeiertag|allerheiligen|mariae? (?:himmelfahrt|empfangnis)|new year'?s day|memorial day|labor day|thanksgiving(?: day)?|christmas(?: day| eve)?|presidents'? day|veterans day|columbus day|martin luther king.{0,12}|juneteenth|capodanno|ferragosto|natale|epifania|pasqua|noel|jour de l'an|heute|morgen|today|tomorrow|termine?|events?|eventos?|wydarzenia|dzisiaj|veranstaltung(?:en)?|kalender|calendar|details?|kalendar(?: akci)?|calendario|agenda|eventi|akce|actualites|notizie|news|aktuelles|novinky|kontakt|contact|contatti|anschrift|adresse|address|gemeindeamt|amtszeiten|offnungszeiten|opening hours|weitere termine|nachste termine|alle termine|upcoming events|special events|community events|all events|cine|cinema|kino|bio|next events|datum|date|uhrzeit|zeit|time|ort|wo|wann|beginn|start|ende|end|mehr|more|info|alle|all|ganztagig|all day)$/;

// What a calendar calls its sections. Alone they are a filter button, not a title.
const SECTION = /^(?:saude(?: e bem[- ]estar)?|danca|desporto|esportes?|empregabilidade|cultura|educacao|formacao|musica|teatro|exposicoes|exposiciones|deportes?|juventud|infantil|salud|cultura y ocio|sport|sports|musik|music|musique|kultur|culture|theater|theatre|kunst|art|arts|film|bildung|education|gesundheit|health|familie|family|kinder|kids|jugend|youth|senioren|seniors|loisirs|spectacles?|expositions?|concerts?|konzerte?|ausstellungen|exhibitions?|markte|markets|festivals?|feste|hudba|divadlo|vystavy|sluzby|kultura|edukacja|muzyka|teatr|musica e spettacolo|spettacoli|mostre|sagre|cinema e teatro|community|workshops?|kurse|courses?|sonstiges|other|andere|altro|autres?|happy new year!?|merry christmas!?|season'?s greetings!?)$/;

// What a page prints around its events: how many there are, how often it was read,
// that there are none, that the hall is taken, and what the weather does.
const PAGE_FURNITURE = new RegExp([
  String.raw`^[\d ]+ чел\.?$`,
  String.raw`^\d+ (?:eventos?|events?|eventi|evenements?|wydarze\p{L}*|veranstaltung(?:en)?|termine?|akci|akce)(?![\p{L}])`,
  String.raw`^(?:просмотр|kliknij|czytaj dalej|nessun evento|keine (?:veranstaltung|termine)|kein termin|no (?:upcoming )?events|sin eventos|brak wydarzen|zadne akce|closed to the public|events for$)`,
  String.raw`^(?:el municipio|oficina casa consistorial|acontecendo|kategorien?|nabidka|vietor|oblacno|slnecno|st(?:v|r)(?:r|v)tok|csutortok)(?: / \p{L}+)?$`,
  String.raw`\(holiday\)$|(?:^|[^\p{L}])(?:obsazeno|horario|kokous|ules|alimi|ihalesi|tafelausgabe|altol|entsorgung)(?![\p{L}])`,
  // "23 декабря — День ...": the calendar of state days, not something to go to.
  String.raw`^\d{1,2} (?:янв|фев|мар|апр|мая|июн|июл|авг|сен|окт|ноя|дек)\p{L}* [—–-] `,
  // "min. 2 °C max. 8 °C": the weather box.
  String.raw`\d ?° ?[cf](?![\p{L}])`,
  // "6 genmercoledì": a date whose words ran together.
  String.raw`^\d{1,2} \p{L}{3}(?:lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)$`,
].join('|'), 'u');

const CANCELLED = /(?:^|[^\p{L}])(?:abgesagt|entfallt|fallt aus|cancell?ed|annullat[oa]|annulee?s?|cancelad[oa]s?|suspendid[oa]|zrusen[oaey]?|odwolan[eyao]|afgelast|geannuleerd|peruttu|peruutettu|installt|avlyst|aflyst|elmarad|otkazan[oa]?|odpovedan[oa]?|anulat|отменен[оа]?|отменяется)(?![\p{L}])/u;

/** Says that it won't happen. A real event once, so nothing to learn a bad word from. */
export function isCancelled(text: string): boolean { return CANCELLED.test(fold(text)); }

export function isNotAnEvent(title: string, date = ''): boolean {
  const t = fold(title).trim();
  if (CANCELLED.test(t)) return true;
  if (SECTION.test(t) || PAGE_FURNITURE.test(t)) return true;
  // "Maypole 2023" next to a date in 2027: an old article, and the date is not its own.
  const years = (t.match(/(?<!\d)20[0-4]\d(?!\d)/g) ?? []).map(Number);
  if (date && years.length && Math.max(...years) < Number(date.slice(0, 4)) - (date.slice(5, 7) <= '02' ? 1 : 0)) return true;
  return JUST_A_DAY.test(t) || ADDRESS.test(t) || isOnlyDayWords(t) || NOT_AN_EVENT.test(t) || NOT_AN_EVENT_WORD.test(t);
}

// ── The learned half of the same question ────────────────────────────────────
// The list above knows the words somebody thought of. This model sees what it
// rejects and what published event data accepts, and picks up the rest itself:
// that "Ablesung" keeps bad company, in languages nobody wrote a list for.
const SENSE_MIN_EXAMPLES = 3_000;

export function seedSense(): OnlineModel { return new OnlineModel(undefined, 1.5); }

export function soundsLikeNoEvent(model: OnlineModel, title: string): boolean {
  return model.seen >= SENSE_MIN_EXAMPLES && model.score(features(title)) < 0.2;
}

// ── Category ─────────────────────────────────────────────────────────────────

export const TOPICS = ['music', 'sports', 'art', 'food', 'community', 'fitness', 'outdoors'] as const;
export type Topic = typeof TOPICS[number];

const TOPIC_SEEDS: Record<Topic, string> = {
  music: `konzert konzerte neujahrskonzert concert concerto concierto concerto koncert konsert konsertti band live musik music musica musique orchester
   orchestra blaskapelle musikverein chor choir coro jazz rock blues dj party disco karaoke song opera oper operette gala fado flamenco singen
   liederabend musikkapelle philharmonie chorkonzert adventkonzert fruhlingskonzert recital festival openair clubbing tanz ball`,
  sports: `turnier tournament torneo tournoi match spiel fussball football calcio futbol soccer basketball volleyball tennis eishockey hockey rugby
   lauf marathon halbmarathon run race rennen skirennen slalom cup meisterschaft championship campionato radrennen triathlon biathlon schwimmen
   stocksport eisstock schach golf turnen karate`,
  art: `ausstellung vernissage exhibition mostra exposition exposicion exposicao tentoonstelling wystawa vystava theater theatre teatro kabarett
   comedy lesung reading film kino cinema museum galerie gallery kunst art arte culture kultur puppentheater musical ballett ballet cabaret
   buchprasentation vortrag lecture conferenza conference spectacle`,
  food: `weinfest wein wine vino vin heuriger heurigen markt market mercato mercatino marche mercado bauernmarkt farmers wochenmarkt flohmarkt
   christkindlmarkt weihnachtsmarkt adventmarkt christmas-market genuss kulinarik food essen fruhstuck brunch dinner sagra degustation bier beer
   bierfest grillfest punsch gluhwein kirtag oktoberfest tasting kochkurs fischessen`,
  community: `fest dorffest stadtfest feuerwehrfest feuerwehr pfarrfest sommerfest kirchweih kermesse fete fiesta festa sagra fasching faschingsumzug
   maskenball karneval carnival carnevale krampus perchten nikolo maibaum sonnwend osterfeuer umzug parade kinderfest kinder children family familien
   senioren treffen meetup charity benefiz story-time storytime storywalk craft basteln spielenachmittag workshop kurs neujahrsempfang frauen verein bingo
   silvesterparty feuerwerk fireworks messe gottesdienst sternsinger`,
  fitness: `yoga pilates zumba fitness gymnastik turnkurs workout training meditation qigong tai-chi stretching rueckenfit aerobic`,
  outdoors: `wanderung wandertag wandern hike hiking walk spaziergang schneeschuhwanderung fackelwanderung escursione randonnee balade senderismo
   radtour bike nature natur garden garten naturfuhrung wildlife vogel birding ski skitour rodeln mountain berg nachtwachterfuhrung`,
};

/** Seven little models, one per topic, plus "none of them" → a plain event. */
export class TopicModel {
  readonly models: Record<Topic, OnlineModel>;
  constructor(models?: Partial<Record<Topic, OnlineModel>>) {
    this.models = {} as Record<Topic, OnlineModel>;
    for (const t of TOPICS) this.models[t] = models?.[t] ?? seedTopic(t);
  }

  classify(title: string, description = ''): Topic | 'events' {
    const f = features(title);
    const d = features(description.slice(0, 300));
    let best: Topic | 'events' = 'events', bestScore = 0.5;
    for (const t of TOPICS) {
      // The title says what it is; the description only helps a little.
      const s = this.models[t].score(f) + (d.length ? 0.15 * (this.models[t].score(d) - 0.12) : 0);
      if (s > bestScore) { best = t; bestScore = s; }
    }
    return best;
  }

  train(title: string, topic: string): void {
    const f = features(title);
    for (const t of TOPICS) this.models[t].train(f, t === topic, t === topic ? 1 : 0.4);
  }

  get seen(): number { return this.models.music.seen; }

  toJSON(): Record<string, StoredModel> {
    return Object.fromEntries(TOPICS.map(t => [t, this.models[t].toJSON()]));
  }

  static from(raw: Record<string, StoredModel> | null | undefined): TopicModel {
    const m: Partial<Record<Topic, OnlineModel>> = {};
    if (raw) for (const t of TOPICS) { const got = OnlineModel.from(raw[t]); if (got) m[t] = got; }
    return new TopicModel(m);
  }
}

function seedTopic(t: Topic): OnlineModel {
  const m = new OnlineModel(undefined, -2);
  for (const w of TOPIC_SEEDS[t].split(/\s+/)) {
    const whole = features(w)[0];
    if (whole !== undefined) m.weights[whole] = 2.6;
    // Beginnings and endings carry the compounds: "Feuerwehr|fest", "Neujahrs|konzert".
    for (const i of features(w).slice(1)) m.weights[i] = Math.max(m.weights[i], 1.1);
  }
  return m;
}
