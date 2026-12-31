// What kind of thing is this listing — and is it something to go to at all?
//
// A town's calendar mixes the summer festival with bin collection day and the
// council's budget meeting. The first list below throws out what nobody goes to
// for fun; the second gives the learning classifier a place to start from.

import { Chooser, titleFeatures, type StoredChooser } from './model';
import { fold } from './dates';
import { soundsOfficial, topicOfLabel, TOPICS, type Topic } from './words';

export { TOPICS, type Topic };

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
  // the same three, as seen on town sites in 30 countries (2026-12-31)
  '^recycling', 'recyclage', '^collectes?\\b', 'ramassage', 'entleerung', 'kehricht', 'aschentonne', 'sperrgut', '^textil$', 'kunststoff$', 'christbaumentsorg', 'vykup papier', 'bulky[- ]', 'zberny dvor', 'zberneho dvor', 'sberny dvur', 'transfer station', 'waste removal', 'tax bills?', 'water bills?',
  'raadsavond', 'raadsinformatie', 'raad vergadert', 'kommunalbestyrels', 'kommunstyrelse', 'kommunestyre', 'hovedutvalg', 'valtuusto', 'assembleia de freguesia', 'reuniao de camara', 'conseil (?:communal|general|municipal|regional)', 'consiglio comunale', '\\bple (?:extra)?ordinari', 'pleno (?:extra)?ordinario', 'town board', 'trustees? meeting', 'sewage', 'elettor', 'kammerwahl', 'decreto', 'regulament', 'ordinance', 'stadtvertretung', 'forseningsmote', 'rozpoct?[eu]',
  'javni poziv', 'izvjesta', 'zapisnik', 'jegyzokonyv', 'eloterjeszt', 'kozlemeny', 'palyazat', 'anunt\\b', 'processo seletivo', 'pracovn(?:ych|i) miest', 'uzavirk', 'duyuru', 'ihale', 'nobetci', 'intrerupere', 'stanovisko', 'zavazne nariaden', 'zapis zak', 'traffic regulation', 'bankstoring', 'storing b', 'uitkering',
  'clos(?:es|ing|e) (?:early|at)', 'library clos', 'holiday hours', '^closed$', 'chiusura', 'mutter-?eltern-?beratung', '\\bberatung(?:en)?\\b', 'accesibilitat', 'accessibilit', 'webmail', 'plano municipal',
  'continue reading', 'czytaj wiecej$', 'ctete vice', 'leggi (?:la|tutto|di piu)', 'inscribite', 'view on facebook', 'search (?:news|and views)', 'events search', 'navegacion de', 'vyhledav', 'vyhladav', '\\brechercher$', 'follow (?:us )?on', 'collapse all', 'event details', '^date trigger', '^optional$', '^descrizione$', '^documenti$', '^information(?:en)?$', '^immagine$', '^data fine$', '^fine evento$', '^aktual\\p{L}*$',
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
// The list above knows the words somebody thought of. This model learned from a
// thousand titles sorted by hand (lessons.json), and goes on learning from what the
// list rejects and what published event data accepts.

const NO_EVENT = 0, REAL = 1;

export class Sense {
  constructor(readonly model = new Chooser(2)) {}
  /** How sure it is that this is something to go to, 0 to 1. */
  score(title: string): number { return this.model.odds(titleFeatures(title))[REAL]; }
  /**
   * Is it sure this is no event? A hunch is not enough: the title must also name some
   * town hall business. On hunches alone, one in fourteen titles it threw out was a
   * real event, "Serata Storica" or a match by its league's name.
   */
  rejects(title: string, line: number): boolean { return soundsOfficial(title) && this.score(title) < line; }
  train(title: string, real: boolean, rate: number): void { this.model.train(titleFeatures(title), real ? REAL : NO_EVENT, rate); }
  get seen(): number { return this.model.seen; }
  toJSON(): StoredChooser { return this.model.toJSON(); }
  static from(raw: StoredChooser | null | undefined): Sense | null { const m = Chooser.from(raw, 2); return m && new Sense(m); }
}

// ── Category ─────────────────────────────────────────────────────────────────

/** Less sure than this, and the listing stays a plain "event". */
const SURE_ENOUGH = 0.4;

export class TopicModel {
  constructor(readonly model = new Chooser(TOPICS.length)) {}

  /** The most likely topic of a title, and how sure it is. */
  guess(title: string, description = ''): { topic: Topic; sure: number } {
    const odds = this.model.odds(titleFeatures(title));
    // The title says what it is; the description only settles what the title leaves open.
    if (description) this.model.odds(titleFeatures(description.slice(0, 300))).forEach((o, k) => { odds[k] = 0.8 * odds[k] + 0.2 * o; });
    const best = odds.indexOf(Math.max(...odds));
    return { topic: TOPICS[best], sure: odds[best] };
  }

  /** `label` is what the website itself calls it, when it does. */
  classify(title: string, description = '', label?: string): Topic | 'events' {
    const told = topicOfLabel(label);
    if (told) return told;
    if (titleFeatures(title).length === 0) return 'events';
    const { topic, sure } = this.guess(title, description);
    return sure >= SURE_ENOUGH ? topic : 'events';
  }

  train(title: string, topic: Topic, rate: number): void { this.model.train(titleFeatures(title), TOPICS.indexOf(topic), rate); }

  get seen(): number { return this.model.seen; }
  toJSON(): StoredChooser { return this.model.toJSON(); }
  static from(raw: StoredChooser | null | undefined): TopicModel | null { const m = Chooser.from(raw, TOPICS.length); return m && new TopicModel(m); }
}
