import { MONTHS } from "@haben/core";

/**
 * Logik des Datumsfelds (`DatumFeld`) ohne React: Werte sind ISO-Daten (`JJJJ-MM-TT`) wie bei `<input type="date">`, das
 * Feld zeigt sie deutsch (`TT.MM.JJJJ`). Gerechnet wird in UTC, damit keine Zeitzone einen Tag verschiebt.
 */

/** Höchstes Jahr wie bei `<input type="date">` in Chromium; die Formulare prüfen engere Grenzen selbst */
const MAX_YEAR = 275760;

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** ISO-Datum aus Jahr, Monat (1–12) und Tag; Jahre unter 1000 vierstellig mit Nullen wie im Browser */
export function isoDate(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** Jahr, Monat (1–12) und Tag eines gültigen ISO-Datums, sonst null */
export function parseIso(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4,6})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return isCalendarDate(year, month, day) ? { year, month, day } : null;
}

function isCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1 || year > MAX_YEAR || month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

/** Tage im Monat (1–12) */
export function daysInMonth(year: number, month: number): number {
  const date = new Date(Date.UTC(2000, month, 0));
  date.setUTCFullYear(year, month, 0);
  return date.getUTCDate();
}

/** Wie das Feld einen Wert zeigt: „03.11.2026“; leer oder ungültig bleibt der Text, wie er ist */
export function formatDateInput(value: string): string {
  const date = parseIso(value);
  return date ? `${pad(date.day)}.${pad(date.month)}.${pad(date.year, 4)}` : value;
}

/**
 * Liest, was getippt ist: „3.11.2026“, „03.11.2026“, auch mit Komma, Schrägstrich, Strich oder Leerzeichen statt Punkt
 * (Zifferntastatur am Handy), „03112026“ ohne Trenner und ISO („2026-11-03“, wie Playwright `fill` und Einfügen aus
 * anderen Programmen). Auch ein zweistelliges Jahr gilt (`shortDateInput`), außer es kann der Anfang eines vierstelligen
 * sein. Leer gibt "", alles, was kein Kalendertag ist, null.
 */
export function parseDateInput(text: string, today: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return "";
  const teile = dateShape(trimmed);
  if (!teile) return STARTS_FULL_YEAR.test(trimmed) ? null : shortDateInput(trimmed, today);
  const { year, month, day } = teile;
  return isCalendarDate(year, month, day) ? isoDate(year, month, day) : null;
}

/**
 * So fangen die Jahre 1800 bis 2099 an: „1.7.20“ steht auch auf dem Weg zu „1.7.2026“ im Feld. Gälte es sofort, rechnete das
 * Formular kurz mit 2020. Ein solches Jahr gilt deshalb erst, wenn das Feld fertig ist (Verlassen, Enter).
 */
const STARTS_FULL_YEAR = /(?:18|19|20)$/;

/** So weit darf ein zweistelliges Jahr in der Zukunft liegen, sonst meint es das vorige Jahrhundert (Geburtstag, alte Anschaffung) */
const SHORT_YEAR_AHEAD = 20;

/**
 * Liest ein Datum mit zweistelligem Jahr (#3972): „1.7.26“ und „010726“, Trenner wie bei `parseDateInput`. Alles
 * andere, auch ein vierstelliges Jahr, gibt null.
 */
export function shortDateInput(text: string, today: string): string | null {
  const teile = shortDateShape(text.trim(), today);
  return teile && isCalendarDate(teile.year, teile.month, teile.day) ? isoDate(teile.year, teile.month, teile.day) : null;
}

/** Wie `dateShape` für die Formen von `shortDateInput`, das Jahr schon mit Jahrhundert */
function shortDateShape(text: string, today: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{1,2})[.,/\- ](\d{1,2})[.,/\- ](\d{2})$/.exec(text) ?? /^(\d{2})(\d{2})(\d{2})$/.exec(text);
  const now = parseIso(today);
  if (!match || !now) return null;
  const latest = now.year + SHORT_YEAR_AHEAD;
  return { year: latest - ((latest - Number(match[3])) % 100), month: Number(match[2]), day: Number(match[1]) };
}

/** Tag, Monat und Jahr aus einem Text in einer der Formen von `parseDateInput`, ob es den Tag gibt oder nicht; sonst null */
function dateShape(text: string): { year: number; month: number; day: number } | null {
  const iso = /^(\d{4,6})-(\d{2})-(\d{2})$/.exec(text);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  const match = /^(\d{1,2})[.,/\- ](\d{1,2})[.,/\- ](\d{4,6})$/.exec(text) ?? /^(\d{2})(\d{2})(\d{4})$/.exec(text);
  return match ? { year: Number(match[3]), month: Number(match[2]), day: Number(match[1]) } : null;
}

/**
 * Meldung für einen Text in der Form eines Datums, den es nicht gibt („31.04.2026“), mit dem Grund, wo es einen kurzen
 * gibt; null für ein Datum, das es gibt, und für Text in anderer Form.
 */
function nonexistentDate(text: string, today: string): string | null {
  const teile = dateShape(text.trim()) ?? shortDateShape(text.trim(), today);
  if (!teile) return null;
  const { year, month, day } = teile;
  if (isCalendarDate(year, month, day)) return null;
  const datum = `Den ${pad(day)}.${pad(month)}.${pad(year, 4)} gibt es nicht`;
  if (month < 1 || month > 12) return `${datum}, ein Jahr hat 12 Monate.`;
  if (year < 1 || year > MAX_YEAR || day < 1) return `${datum}.`;
  // Nur beim Februar hängt die Zahl der Tage vom Jahr ab
  const monat = month === 2 ? `Februar ${year}` : MONTHS[month - 1];
  return `${datum}, der ${monat} hat ${daysInMonth(year, month)} Tage.`;
}

/** Liegt der Tag außerhalb von `min` und `max`? ISO-Daten vergleichen sich als Text, solange das Jahr vierstellig ist */
export function outsideBounds(value: string, min?: string, max?: string): boolean {
  return Boolean((min && value < min) || (max && value > max));
}

/** Meldung für einen Tag außerhalb von `min` und `max`, mit den Grenzen, die gesetzt sind; sonst null */
export function boundsError(value: string, min?: string, max?: string): string | null {
  if (!parseIso(value) || !outsideBounds(value, min, max)) return null;
  if (min && max) return `Wähle einen Tag vom ${formatDateInput(min)} bis ${formatDateInput(max)}.`;
  return min ? `Wähle einen Tag ab dem ${formatDateInput(min)}.` : `Wähle einen Tag bis zum ${formatDateInput(max ?? "")}.`;
}

/**
 * Was das Datumsfeld selbst am Feld meldet: getippter Text (`draft`), der kein Kalendertag ist (bei der Form eines Datums
 * mit dem Grund), sonst ein Wert außerhalb der Grenzen; `today` steht als Beispiel in der Meldung.
 */
export function inputError(draft: string | null, value: string, min: string | undefined, max: string | undefined, today: string): string | null {
  if (draft !== null && parseDateInput(draft, today) === null)
    return nonexistentDate(draft, today) ?? `Trag ein gültiges Datum als TT.MM.JJJJ ein, etwa ${formatDateInput(today)}.`;
  return boundsError(value, min, max);
}

/** Verschiebt ein ISO-Datum um Tage */
export function addDays(value: string, days: number): string {
  const date = parseIso(value);
  if (!date) return value;
  const next = new Date(0);
  next.setUTCFullYear(date.year, date.month - 1, date.day + days);
  // Kein Buchungsjahr: Datum aus Date-Teilen
  return isoDate(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

/** Verschiebt um Monate; der Tag bleibt, am Monatsende höchstens der letzte (31.01. + 1 Monat = 28./29.02.) */
export function addMonths(value: string, months: number): string {
  const date = parseIso(value);
  if (!date) return value;
  const index = date.year * 12 + date.month - 1 + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return isoDate(year, month, Math.min(date.day, daysInMonth(year, month)));
}

/** Der Tag nach dem Sprung zu Jahr und Monat (1–12): derselbe Tag, höchstens der letzte des Monats, in die Grenzen gerückt */
export function monthJump(day: string, year: number, month: number, min?: string, max?: string): string {
  const next = isoDate(year, month, Math.min(parseIso(day)?.day ?? 1, daysInMonth(year, month)));
  if (min && next < min) return min;
  if (max && next > max) return max;
  return next;
}

/** Erstes der zwölf Jahre im Jahresraster des Kalenders, das `year` zeigt: ein Vielfaches von zwölf (2016 bis 2027) */
export function yearPageStart(year: number): number {
  return Math.floor(year / 12) * 12;
}

/** Wochentag mit Montag = 0 bis Sonntag = 6 */
export function weekday(value: string): number {
  const date = parseIso(value);
  if (!date) return 0;
  const d = new Date(0);
  d.setUTCFullYear(date.year, date.month - 1, date.day);
  return (d.getUTCDay() + 6) % 7;
}

/**
 * Die Wochen eines Monats für das Raster, Montag zuerst: je Woche sieben Tage als ISO-Datum, `null` für Tage aus dem
 * Monat davor oder danach (die Zellen bleiben leer).
 */
export function monthWeeks(year: number, month: number): (string | null)[][] {
  const first = isoDate(year, month, 1);
  const days = Array.from({ length: daysInMonth(year, month) }, (_, index) => isoDate(year, month, index + 1));
  const weeks = Math.ceil((weekday(first) + days.length) / 7);
  const cells = [...Array.from({ length: weekday(first) }, () => null), ...days];
  return Array.from({ length: weeks }, (_, week) => Array.from({ length: 7 }, (_, column) => cells[week * 7 + column] ?? null));
}

/** Ergänzt für den Kalender den fehlenden Tag. Der Text im Feld bleibt bis zur Wahl eines Tages erhalten. */
function calendarDateShape(text: string, today: string) {
  const full = dateShape(text) ?? shortDateShape(text, today);
  if (full) return full;
  const iso = /^(\d{4,6})-(\d{1,2})(?:-(\d{0,2}))?$/.exec(text);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) || 1 };
  const german = /^[.,/\- ]?(\d{1,2})[.,/\- ](\d{4,6})$/.exec(text);
  return german ? { year: Number(german[2]), month: Number(german[1]), day: 1 } : null;
}

/**
 * Der Starttag im Kalender: beim getippten Datum höchstens der Monatsletzte, sonst der gewählte Tag oder heute, in die Grenzen gerückt
 * (ein Kalender, der auf einem gesperrten Tag öffnet, böte nichts zum Wählen).
 */
export function initialDay(value: string, today: string, min?: string, max?: string, draft?: string | null): string {
  const parts = draft ? calendarDateShape(draft.trim(), today) : null;
  const fallback = parseIso(value) ? value : today;
  const start =
    parts && isCalendarDate(parts.year, parts.month, 1)
      ? isoDate(parts.year, parts.month, Math.max(1, Math.min(parts.day, daysInMonth(parts.year, parts.month))))
      : fallback;
  if (min && parseIso(min) && start < min) return min;
  if (max && parseIso(max) && start > max) return max;
  return start;
}

/**
 * Wohin eine Taste im Kalender führt (APG „Date Picker Dialog“): Pfeile um einen Tag bzw. eine Woche, Pos1 und Ende an
 * Anfang und Ende der Woche, Bild auf/ab um einen Monat, mit Umschalt um ein Jahr. Grenzen halten den Tag fest, statt
 * auf einen gesperrten zu springen. Andere Tasten: null.
 */
export function keyStep(day: string, key: string, shift: boolean, min?: string, max?: string): string | null {
  const next = unboundedStep(day, key, shift);
  if (next === null) return null;
  if (min && next < min) return min;
  if (max && next > max) return max;
  return next;
}

/** Ziel einer Taste nach `keyStep`, ohne Grenzen; andere Tasten: null */
function unboundedStep(day: string, key: string, shift: boolean): string | null {
  if (key === "ArrowLeft") return addDays(day, -1);
  if (key === "ArrowRight") return addDays(day, 1);
  if (key === "ArrowUp") return addDays(day, -7);
  if (key === "ArrowDown") return addDays(day, 7);
  if (key === "Home") return addDays(day, -weekday(day));
  if (key === "End") return addDays(day, 6 - weekday(day));
  if (key === "PageUp") return addMonths(day, shift ? -12 : -1);
  if (key === "PageDown") return addMonths(day, shift ? 12 : 1);
  return null;
}
