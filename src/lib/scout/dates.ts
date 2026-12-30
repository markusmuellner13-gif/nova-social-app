// Reading dates the way towns write them, in the languages towns write in.
//
// A village's calendar is prose on a page, not data: "Fr, 01.01.2027",
// "1° gennaio 2027 ore 21:00", "3 au 5 juillet 2027", "2027年1月3日". This turns
// each into a plain date. It is strict on purpose — a wrong date on a real
// event sends somebody to an empty village square, so anything ambiguous is
// left unread.

export interface FoundDate {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, when the text gives one right after the date. */
  time?: string;
  /** The last day, when the text writes a span as "2.–5.1.2027". */
  until?: string;
  /** Where in the text it starts and ends. */
  index: number;
  end: number;
}

// Letters with a stroke have no accent to take off: "ogłoszenie" is "ogloszenie".
const STROKES: Record<string, string> = { ł: 'l', ø: 'o', đ: 'd', ı: 'i' };

/** Lower case, no accents. Keeps the length equal so positions carry over. */
export function fold(s: string): string {
  let out = '';
  for (const ch of s.toLowerCase()) {
    const base = STROKES[ch] ?? ch.normalize('NFD')[0];
    out += (ch.length === 1 ? (base ?? ch).slice(0, 1) : ch);
  }
  return out;
}

// Month names by their distinctive beginnings, accents removed. Order matters
// only where one is a prefix of another; whole words are compared first.
const MONTH_WORDS: string[][] = [
  ['january', 'jan', 'januar', 'janner', 'jaenner', 'gennaio', 'gen', 'janvier', 'janv', 'enero', 'ene', 'janeiro', 'januari', 'stycznia', 'styczen', 'ledna', 'leden', 'januara', 'januar', 'januarja', 'sijecnja', 'sijecanj', 'tammikuuta', 'tammikuu', 'ianuarie', 'ian', 'ocak', 'ιανουαριου', 'января', 'январь', 'січня', 'jaanuar', 'janvaris', 'sausio', 'gener', 'urtarrila'],
  ['february', 'feb', 'februar', 'feber', 'febbraio', 'fevrier', 'fevr', 'febrero', 'fevereiro', 'fev', 'februari', 'lutego', 'luty', 'unora', 'unor', 'februara', 'februarja', 'veljace', 'veljaca', 'helmikuuta', 'helmikuu', 'februarie', 'subat', 'φεβρουαριου', 'февраля', 'февраль', 'лютого', 'veebruar', 'februaris', 'vasario', 'febrer', 'otsaila'],
  ['march', 'mar', 'marz', 'maerz', 'mrz', 'marzo', 'mars', 'marco', 'maart', 'mrt', 'marca', 'marzec', 'brezna', 'brezen', 'marec', 'ozujka', 'ozujak', 'maaliskuuta', 'maaliskuu', 'martie', 'mart', 'marts', 'μαρτιου', 'марта', 'март', 'березня', 'marcius', 'marciusi', 'kovo', 'martxoa'],
  ['april', 'apr', 'aprile', 'avril', 'avr', 'abril', 'abr', 'kwietnia', 'kwiecien', 'dubna', 'duben', 'aprila', 'travnja', 'travanj', 'huhtikuuta', 'huhtikuu', 'aprilie', 'nisan', 'απριλιου', 'апреля', 'апрель', 'квітня', 'aprilis', 'balandzio', 'apirila'],
  ['may', 'mai', 'maggio', 'mag', 'mayo', 'maio', 'mei', 'maja', 'maj', 'kvetna', 'kveten', 'svibnja', 'svibanj', 'toukokuuta', 'toukokuu', 'mayis', 'μαιου', 'мая', 'май', 'травня', 'majus', 'majs', 'geguzes', 'maig', 'maiatza', 'mája'],
  ['june', 'jun', 'juni', 'giugno', 'giu', 'juin', 'junio', 'junho', 'czerwca', 'czerwiec', 'cervna', 'cerven', 'juna', 'junija', 'lipnja', 'lipanj', 'kesakuuta', 'kesakuu', 'iunie', 'haziran', 'ιουνιου', 'июня', 'июнь', 'червня', 'junius', 'juuni', 'junijs', 'birzelio', 'juny', 'ekaina'],
  ['july', 'jul', 'juli', 'luglio', 'lug', 'juillet', 'juil', 'julio', 'julho', 'lipca', 'cervence', 'cervenec', 'jula', 'julija', 'srpnja', 'srpanj', 'heinakuuta', 'heinakuu', 'iulie', 'temmuz', 'ιουλιου', 'июля', 'июль', 'липня', 'julius', 'juuli', 'julijs', 'liepos', 'juliol', 'uztaila'],
  ['august', 'aug', 'agosto', 'ago', 'aout', 'augustus', 'sierpnia', 'sierpien', 'srpna', 'srpen', 'augusta', 'avgusta', 'avgust', 'kolovoza', 'kolovoz', 'elokuuta', 'elokuu', 'agustos', 'αυγουστου', 'августа', 'август', 'серпня', 'augusztus', 'augusts', 'rugpjucio', 'agost', 'abuztua', 'augusti'],
  ['september', 'sep', 'sept', 'settembre', 'set', 'septembre', 'septiembre', 'setembro', 'wrzesnia', 'wrzesien', 'zari', 'septembra', 'rujna', 'rujan', 'syyskuuta', 'syyskuu', 'septembrie', 'eylul', 'σεπτεμβριου', 'сентября', 'сентябрь', 'вересня', 'szeptember', 'septembris', 'rugsejo', 'setembre', 'iraila'],
  ['october', 'oct', 'oktober', 'okt', 'ottobre', 'ott', 'octobre', 'octubre', 'outubro', 'out', 'pazdziernika', 'pazdziernik', 'rijna', 'rijen', 'oktobra', 'listopada', 'lokakuuta', 'lokakuu', 'octombrie', 'ekim', 'οκτωβριου', 'октября', 'октябрь', 'жовтня', 'oktoober', 'oktobris', 'spalio', 'urria', 'oktobar'],
  ['november', 'nov', 'novembre', 'noviembre', 'novembro', 'listopad', 'listopadu', 'novembra', 'studenoga', 'studenog', 'studeni', 'marraskuuta', 'marraskuu', 'noiembrie', 'kasim', 'νοεμβριου', 'ноября', 'ноябрь', 'листопада', 'novembris', 'lapkricio', 'azaroa', 'novembar'],
  ['december', 'dec', 'dezember', 'dez', 'dicembre', 'dic', 'decembre', 'diciembre', 'dezembro', 'grudnia', 'grudzien', 'prosince', 'prosinec', 'decembra', 'prosinca', 'prosinac', 'joulukuuta', 'joulukuu', 'decembrie', 'aralik', 'δεκεμβριου', 'декабря', 'декабрь', 'грудня', 'detsember', 'decembris', 'gruodzio', 'desembre', 'abendua', 'desember', 'des', 'decembar'],
];

const MONTHS = new Map<string, number>();
MONTH_WORDS.forEach((words, i) => words.forEach(w => { const k = fold(w); if (!MONTHS.has(k)) MONTHS.set(k, i + 1); }));
// "listopada" is October in Croatian and November in Polish: the country decides.
const POLISH_LISTOPADA = 11;

const WORD = [...MONTHS.keys()].sort((a, b) => b.length - a.length).join('|');
// Joining words between day, month and year: "1 de enero de 2027", "3rd of May".
const OF = "(?:\\s*(?:de|di|of|d[’'])\\s+|\\.?\\s*[-/]?\\s*)";

const ISO = /(?<!\d)(20\d\d)-(\d\d)-(\d\d)(?:[t ](\d\d):(\d\d))?(?!\d)/g;
const CJK = /(20\d\d)\s*[年년]\s*(\d{1,2})\s*[月월]\s*(\d{1,2})\s*[日일]/g;
const YMD = /(?<!\d)(20\d\d)[./]\s?(\d{1,2})[./]\s?(\d{1,2})(?!\d)/g;
const DMY = /(?<![\d.,/-])(\d{1,2})([./-])\s?(\d{1,2})\2\s?(20\d\d|\d\d)(?![\d/]|[.,]\d)/g;
const D_MONTH = new RegExp(`(?<![\\d.:])(\\d{1,2})(?:st|nd|rd|th|er|º|°|ª)?${OF}(${WORD})(?![\\p{L}])(?:\\.?,?\\s*(?:de\\s+|del\\s+)?(20\\d\\d))?`, 'gu');
const MONTH_D = new RegExp(`(?<![\\p{L}])(${WORD})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:.]\\d|\\d)(?:,?\\s+(20\\d\\d))?`, 'gu');
const TIME_AFTER = /^[^\d]{0,24}?(?<!\d)(\d{1,2})(?:[:.h](\d\d))?\s*(uhr|h\b|hrs|pm|am|p\.m\.|a\.m\.|時)?/;

const SPAN_START = /(?<![\d:.])(\d{1,2})\.?(?:\s?(\d{1,2})\.)?\s*(?:-|–|—|bis|to|al|au|a|do|t\/m|tot)\s*$/;

const pad = (n: number) => String(n).padStart(2, '0');

function valid(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function timeAfter(folded: string, end: number): string | undefined {
  const m = TIME_AFTER.exec(folded.slice(end, end + 40));
  if (!m) return undefined;
  // A bare number is only a time when it is written as one.
  if (!m[2] && !m[3]) return undefined;
  let h = +m[1];
  const min = m[2] ? +m[2] : 0;
  if (/^p/.test(m[3] ?? '') && h < 12) h += 12;
  if (/^a/.test(m[3] ?? '') && h === 12) h = 0;
  // Midnight is what calendars print when they mean "all day".
  return h < 24 && min < 60 && (h || min) ? `${pad(h)}:${pad(min)}` : undefined;
}

export interface DateOptions {
  /** Today, YYYY-MM-DD. */
  today: string;
  /** Country the page is from: the US writes the month first. */
  country?: string;
}

const MONTH_FIRST = /^(united states|usa|us|philippines)$/i;

/** Every date in a text, in reading order. */
export function findDates(text: string, { today, country = '' }: DateOptions): FoundDate[] {
  const s = fold(text);
  const out: FoundDate[] = [];
  const add = (y: number, m: number, d: number, index: number, end: number, time?: string) => {
    if (!valid(y, m, d)) return;
    if (out.some(o => index < o.end && end > o.index)) return;
    const date = `${y}-${pad(m)}-${pad(d)}`;
    // "02. – 05.01.2027", "3 au 5 juillet": the first day borrows its month
    // from the second.
    const lead = SPAN_START.exec(s.slice(Math.max(0, index - 14), index));
    if (lead) {
      const first = +lead[1], firstMonth = lead[2] ? +lead[2] : m;
      const fy = firstMonth > m ? y - 1 : y;
      const from = `${fy}-${pad(firstMonth)}-${pad(first)}`;
      if (valid(fy, firstMonth, first) && from < date) {
        out.push({ date: from, until: date, time: timeAfter(s, end), index: index - lead[0].length, end });
        return;
      }
    }
    out.push({ date, time: time ?? timeAfter(s, end), index, end });
  };
  const month = (w: string) => (w === 'listopada' && /poland/i.test(country) ? POLISH_LISTOPADA : MONTHS.get(w) ?? 0);
  // Without a year a date means the next one to come — but only when that is
  // soon. "3 May" read in June is far more likely an old notice than next year.
  const guessYear = (m: number, d: number): number => {
    const y = +today.slice(0, 4);
    for (const c of [y, y + 1]) {
      if (!valid(c, m, d)) continue;
      const ahead = (Date.UTC(c, m - 1, d) - Date.parse(today)) / 86_400_000;
      if (ahead >= 0) return ahead <= 180 ? c : 0;
    }
    return 0;
  };

  for (const m of s.matchAll(ISO)) add(+m[1], +m[2], +m[3], m.index, m.index + m[0].length, m[4] && `${m[4]}${m[5]}` !== '0000' ? `${m[4]}:${m[5]}` : undefined);
  for (const m of s.matchAll(CJK)) add(+m[1], +m[2], +m[3], m.index, m.index + m[0].length);
  for (const m of s.matchAll(YMD)) add(+m[1], +m[2], +m[3], m.index, m.index + m[0].length);
  for (const m of s.matchAll(DMY)) {
    const y = m[4].length === 2 ? 2000 + +m[4] : +m[4];
    const us = m[2] === '/' && MONTH_FIRST.test(country.trim());
    add(y, us ? +m[1] : +m[3], us ? +m[3] : +m[1], m.index, m.index + m[0].length);
  }
  for (const m of s.matchAll(D_MONTH)) {
    const mo = month(m[2]);
    const y = m[3] ? +m[3] : guessYear(mo, +m[1]);
    if (y) add(y, mo, +m[1], m.index, m.index + m[0].length);
  }
  for (const m of s.matchAll(MONTH_D)) {
    const mo = month(m[1]);
    const y = m[3] ? +m[3] : guessYear(mo, +m[2]);
    if (y) add(y, mo, +m[2], m.index, m.index + m[0].length);
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Whether the words between two dates make them a range ("3.1. bis 6.1."). */
export function isRangeJoin(between: string): boolean {
  return /^[\s,.]*(?:\d{1,2}[:.]\d\d\s*(?:uhr|h)?\s*)?(?:-|–|—|bis|to|until|till|through|au|al|a|ate|hasta|tot|do|til|till|saakka|~|〜|–)[\s,.]*(?:\p{L}{2,12}[.,]?\s*)?$/u.test(fold(between).trim() + ' ')
    || /^\s*[-–—]\s*$/.test(between);
}
