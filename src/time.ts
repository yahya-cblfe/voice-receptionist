// Time-zone helpers with no libraries. All booking math happens in the
// business's local time zone (e.g. Europe/Madrid), so summer/winter time
// changes are handled by the built-in Intl API.

import type { WeekdayKey } from './types.ts';

export const WEEKDAYS: WeekdayKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export interface LocalParts {
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  weekday: WeekdayKey;
}

export function toLocal(utc: Date, tz: string): LocalParts {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  });
  const p = Object.fromEntries(f.formatToParts(utc).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, weekday: p.weekday.toLowerCase().slice(0, 3) as WeekdayKey };
}

/** Offset of `tz` from UTC at instant `utc`, in minutes (Madrid winter = +60). */
function offsetMinutes(utc: Date, tz: string): number {
  const l = toLocal(utc, tz);
  const asUtc = Date.UTC(+l.date.slice(0, 4), +l.date.slice(5, 7) - 1, +l.date.slice(8, 10), +l.time.slice(0, 2), +l.time.slice(3, 5));
  return Math.round((asUtc - Math.floor(utc.getTime() / 60000) * 60000) / 60000);
}

/** "2026-11-16" + "17:00" in Europe/Madrid -> the matching UTC Date. */
export function localToUtc(date: string, time: string, tz: string): Date {
  const guess = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), +time.slice(0, 2), +time.slice(3, 5));
  let result = guess - offsetMinutes(new Date(guess), tz) * 60000;
  // Second pass fixes the guess when it landed on the other side of a DST change.
  result = guess - offsetMinutes(new Date(result), tz) * 60000;
  return new Date(result);
}

export function addDays(date: string, n: number): string {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + n));
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(date: string): WeekdayKey {
  return WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
}

export function minutes(hhmm: string): number {
  return +hhmm.slice(0, 2) * 60 + +hhmm.slice(3, 5);
}

export function hhmm(totalMinutes: number): string {
  return `${String(Math.floor(totalMinutes / 60)).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}`;
}

const LOCALES: Record<string, string> = { es: 'es-ES', ca: 'ca-ES', fr: 'fr-FR', en: 'en-GB', de: 'de-DE', it: 'it-IT', pt: 'pt-PT' };

/** "lunes 16 de noviembre" (for the voice agent to read out). */
export function spokenDate(date: string, lang: string): string {
  return new Intl.DateTimeFormat(LOCALES[lang] ?? 'es-ES', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(`${date}T12:00:00Z`));
}

// ---------- understanding what callers say about dates ----------

const WEEKDAY_WORDS: [WeekdayKey, string[]][] = [
  ['mon', ['lunes', 'dilluns', 'lundi', 'monday', 'mon']],
  ['tue', ['martes', 'dimarts', 'mardi', 'tuesday', 'tue']],
  ['wed', ['miercoles', 'dimecres', 'mercredi', 'wednesday', 'wed']],
  ['thu', ['jueves', 'dijous', 'jeudi', 'thursday', 'thu']],
  ['fri', ['viernes', 'divendres', 'vendredi', 'friday', 'fri']],
  ['sat', ['sabado', 'dissabte', 'samedi', 'saturday', 'sat']],
  ['sun', ['domingo', 'diumenge', 'dimanche', 'sunday', 'sun']],
];

const MONTH_WORDS = [
  ['enero', 'gener', 'janvier', 'january'], ['febrero', 'febrer', 'fevrier', 'february'], ['marzo', 'marc', 'mars', 'march'],
  ['abril', 'avril', 'april'], ['mayo', 'maig', 'mai', 'may'], ['junio', 'juny', 'juin', 'june'],
  ['julio', 'juliol', 'juillet', 'july'], ['agosto', 'agost', 'aout', 'august'], ['septiembre', 'setembre', 'septembre', 'september'],
  ['octubre', 'octobre', 'october'], ['noviembre', 'novembre', 'november'], ['diciembre', 'desembre', 'decembre', 'december'],
];

function plain(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Turns "mañana", "el viernes", "20/11", "el 20", "2026-11-20", "demà", "tomorrow"
 * into YYYY-MM-DD, relative to `today` (local date). Returns null if no date found.
 */
export function parseDate(text: string, today: string): string | null {
  const s = plain(text);
  let m = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  if (/\b(pasado manana|despres de dema|dema passat|apres-demain|apres demain|day after tomorrow)\b/.test(s)) return addDays(today, 2);
  // Spanish "mañana" means both "tomorrow" and "morning" ("por la mañana").
  const withoutMorning = s.replace(/\b(por|de|a) la manana\b|\bpor las mananas\b/g, ' ');
  if (/\b(manana|dema|demain|tomorrow)\b/.test(withoutMorning)) return addDays(today, 1);
  if (/\b(hoy|avui|aujourd'?hui|today)\b/.test(s)) return today;
  m = s.match(/\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?\b/);
  if (m) return futureDate(today, +m[2], +m[1], m[3]);
  for (let mi = 0; mi < 12; mi++) {
    for (const w of MONTH_WORDS[mi]) {
      const r = new RegExp(`\\b(\\d{1,2})\\s*(?:de\\s+|d')?${w}\\b|\\b${w}\\s+(\\d{1,2})\\b`);
      const mm = s.match(r);
      if (mm) return futureDate(today, mi + 1, +(mm[1] ?? mm[2]));
    }
  }
  const next = /\b(proximo|que viene|vinent|prochain|next)\b/.test(s);
  for (const [key, words] of WEEKDAY_WORDS) {
    if (words.some((w) => new RegExp(`\\b${w}\\b`).test(s))) {
      const target = WEEKDAYS.indexOf(key);
      const cur = WEEKDAYS.indexOf(weekdayOf(today));
      let diff = (target - cur + 7) % 7;
      if (diff === 0) diff = 7; // "el lunes" said on a Monday = next Monday
      if (next && diff < 7 && /\b(next week|semana que viene|setmana que ve|setmana vinent|semaine prochaine)\b/.test(s)) diff += 7;
      return addDays(today, diff);
    }
  }
  m = s.match(/\b(?:el|dia|day|le|the)\s+(\d{1,2})\b(?!\s*[:h])/);
  if (m) {
    const day = +m[1];
    const [y, mo] = [+today.slice(0, 4), +today.slice(5, 7)];
    return futureDate(today, day >= +today.slice(8, 10) ? mo : mo + 1, day, String(y));
  }
  return null;
}

function futureDate(today: string, month: number, day: number, year?: string): string | null {
  let y = year ? (year.length === 2 ? 2000 + +year : +year) : +today.slice(0, 4);
  if (month === 13) { month = 1; y += 1; } // "el 5" said on 20 December -> 5 January
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let d = `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (!year && d < today) d = `${y + 1}${d.slice(4)}`;
  // Reject dates that don't exist ("31 de noviembre"), instead of letting them roll into the next month.
  return addDays(d, 0) === d ? d : null;
}

/**
 * Finds a clock time: "17:30", "a las 5", "a las cinco y media de la tarde", "5pm", "17h".
 * Bare small numbers ("a las 5") are read as afternoon when 1..8, because
 * shops are rarely booked at 5 in the morning.
 */
export function parseTime(text: string): string | null {
  const s = plain(text);
  const words: Record<string, number> = {
    una: 1, une: 1, one: 1, dos: 2, dues: 2, deux: 2, two: 2, tres: 3, trois: 3, three: 3, cuatro: 4, quatre: 4, four: 4, cinco: 5, cinc: 5, cinq: 5, five: 5,
    seis: 6, sis: 6, six: 6, siete: 7, set: 7, sept: 7, seven: 7, ocho: 8, vuit: 8, huit: 8, eight: 8, nueve: 9, nou: 9, neuf: 9, nine: 9,
    diez: 10, deu: 10, dix: 10, ten: 10, once: 11, onze: 11, eleven: 11, doce: 12, dotze: 12, douze: 12, twelve: 12, midi: 12, migdia: 12, mediodia: 12, noon: 12,
  };
  let m = s.match(/\b([01]?\d|2[0-3])[:h.]([0-5]\d)\b/);
  let h: number | undefined;
  let min = 0;
  if (m) { h = +m[1]; min = +m[2]; }
  else {
    // Take the first "a las X" whose X really is a number ("voy a ir a las 5" -> 5).
    m = null;
    for (const cand of s.matchAll(/\b(?:a las|a la|sobre las|at|a les|cap a les|vers|a)\s+(\d{1,2}|[a-z]+)\b(?:\s+(?:heures?|hores?))?(\s*y media|\s*i mitja|\s*et demie|\s*thirty|\s*y cuarto|\s*i quart|\s*et quart|\s*menos cuarto|\s*menys quart|\s*moins le quart)?/g)) {
      const isDigit = /^\d+$/.test(cand[1]);
      const bareA = /^a\s/.test(cand[0]) && !/^a (las|la|les)\s/.test(cand[0]); // "voy a una boda" is not 1 o'clock
      if (isDigit || (!bareA && words[cand[1]] !== undefined)) { m = cand; break; }
    }
    const m2 = s.match(/\b(\d{1,2})\s*(am|pm|h)\b/);
    // "cinq heures et demie", "les cinc hores", "five o'clock", "a migdia"
    const m3 = s.match(/\b(\d{1,2}|[a-z]+)\s+(?:heures?|hores?|o clock)\b(\s*et demie|\s*i mitja|\s*et quart|\s*i quart|\s*moins le quart|\s*menys quart)?/) ?? s.match(/\b(midi|migdia|mediodia|noon)\b/);
    if (!m && m3 && (/^\d+$/.test(m3[1]) || words[m3[1]] !== undefined)) m = m3;
    const token = m?.[1] ?? m2?.[1];
    if (token !== undefined) {
      const n = /^\d+$/.test(token) ? +token : words[token];
      if (n !== undefined && n <= 23) {
        h = n;
        const extra = m?.[2]?.trim() ?? '';
        if (/media|mitja|demie|thirty/.test(extra)) min = 30;
        else if (/menos cuarto|moins le quart|menys quart/.test(extra)) { h -= 1; min = 45; }
        else if (/cuarto|quart/.test(extra)) min = 15;
        if (m2?.[2] === 'pm' && h < 12) h += 12;
      }
    }
  }
  if (h === undefined) return null;
  const afternoon = /\b(tarde|tarda|apres-midi|soir|afternoon|evening|vespre|pm)\b/.test(s);
  if (h < 12 && (afternoon || (h >= 1 && h <= 8 && !/\b(manana|mati|matin|morning|am)\b/.test(s)))) h += 12;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function parsePartOfDay(text: string): 'morning' | 'afternoon' | 'evening' | undefined {
  const s = plain(text);
  if (/\b(por la manana|de manana|al mati|el mati|mati|le matin|matin|in the morning|morning)\b/.test(s)) return 'morning';
  if (/\b(a ultima hora|ultima hora|a ultima hora de la tarda|evening|en soiree|soir|en fin de journee|al vespre|vespre)\b/.test(s)) return 'evening';
  if (/\b(por la tarde|tarde|a la tarda|tarda|l'apres-midi|apres-midi|afternoon)\b/.test(s)) return 'afternoon';
  return undefined;
}
