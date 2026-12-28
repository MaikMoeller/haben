import { addDays, naechsterWerktag } from "./holidays.ts";
import { type Cents, formatEuro } from "./money.ts";
import { addMonthsAnchored } from "./recurring.ts";
import type { Bundesland } from "./steuernummer.ts";

/*
 * Ratenzahlung zu einer offenen Rechnung (#4065). Gespeichert sind nur die vereinbarten Raten; wie viel an welcher noch fehlt,
 * folgt immer aus dem offenen Betrag der Rechnung. So bleiben Zahlung, Ausbuchung und Verrechnung, wie sie sind, und die
 * Raten können ihnen nie widersprechen. Rechnung, Buchung und Umsatzsteuer kennen die Raten nicht.
 */

export interface Rate {
  /** JJJJ-MM-TT, letzter Tag für die Zahlung */
  dueDate: string;
  amount: Cents;
}

export interface Ratenplan {
  installments: readonly Rate[];
  agreedOn: string;
  /** Rest fällig gestellt an diesem Tag: Spätere Raten sind seitdem fällig; null, solange die Termine gelten */
  calledOn: string | null;
}

/** Eine Rate mit dem, was an ihr noch fehlt; `dueDate` ist der Tag, der heute gilt */
export interface OffeneRate extends Rate {
  /** Vereinbarter Termin; nach „Rest fällig stellen“ kann er noch bevorstehen */
  vereinbart: string;
  /** Ab 1 */
  nr: number;
  open: Cents;
}

export const RATEN_ABSTAENDE = { woche: "wöchentlich", zwei_wochen: "alle zwei Wochen", monat: "monatlich", quartal: "vierteljährlich" } as const;
export type RatenAbstand = keyof typeof RATEN_ABSTAENDE;

/** Fünf Jahre in Monatsraten */
export const MAX_RATEN = 60;

/** So viele Raten gehen bei diesem Rest höchstens: Jede braucht mindestens einen Cent */
export const hoechstensRaten = (open: Cents) => Math.min(MAX_RATEN, open);

/** Termin der Rate; Monate immer vom ersten Termin aus, damit der 31. nach dem Februar wieder der 31. ist */
function terminNach(ersterTermin: string, abstand: RatenAbstand, schritte: number): string {
  if (abstand === "woche") return addDays(ersterTermin, 7 * schritte);
  if (abstand === "zwei_wochen") return addDays(ersterTermin, 14 * schritte);
  return addMonthsAnchored(ersterTermin, (abstand === "quartal" ? 3 : 1) * schritte, Number(ersterTermin.slice(8)));
}

type Aufteilung = { anzahl: number; betrag?: undefined } | { betrag: Cents; anzahl?: undefined };

/** Gleiche Raten nach Anzahl oder Betrag; was beim Teilen übrig bleibt, steckt in der letzten. Leer, wenn es so nicht geht */
export function ratenVorschlag({ open, ersterTermin, abstand, ...teilung }: { open: Cents; ersterTermin: string; abstand: RatenAbstand } & Aufteilung): Rate[] {
  const anzahl = teilung.anzahl ?? (teilung.betrag > 0 ? Math.ceil(open / teilung.betrag) : 0);
  if (!Number.isInteger(anzahl) || anzahl < 1 || anzahl > hoechstensRaten(open)) return [];
  const rate = teilung.betrag ?? Math.floor(open / anzahl);
  return Array.from({ length: anzahl }, (_, i) => ({
    dueDate: terminNach(ersterTermin, abstand, i),
    amount: i < anzahl - 1 ? rate : open - rate * (anzahl - 1),
  }));
}

/** Raten mit Terminen an Werktagen (§ 193 BGB), wie bei der Fälligkeit einer Rechnung */
export const anWerktagen = (raten: readonly Rate[], bundesland: Bundesland | null): Rate[] =>
  raten.map(({ dueDate, amount }) => ({ dueDate: naechsterWerktag(dueDate, bundesland), amount }));

/** Was gegen die Raten spricht, als Satz; null, wenn sie passen */
export function ratenProblem(raten: readonly Rate[], open: Cents, today: string): string | null {
  if (raten.length < 2) return "Eine Ratenzahlung hat mindestens zwei Raten.";
  if (raten.length > MAX_RATEN) return `Eine Ratenzahlung hat höchstens ${MAX_RATEN} Raten.`;
  const leer = raten.findIndex((r) => r.amount <= 0);
  if (leer >= 0) return `Rate ${leer + 1} braucht einen Betrag über null.`;
  if (raten[0]!.dueDate < today) return "Der erste Termin darf nicht in der Vergangenheit liegen.";
  const verdreht = raten.findIndex((r, i) => i > 0 && r.dueDate <= raten[i - 1]!.dueDate);
  if (verdreht >= 0) return `Rate ${verdreht + 1} muss nach Rate ${verdreht} fällig sein.`;
  const summe = raten.reduce((s, r) => s + r.amount, 0);
  return summe === open ? null : `Die Raten ergeben zusammen ${formatEuro(summe)}, offen sind ${formatEuro(open)}.`;
}

/**
 * Was an jeder Rate noch fehlt, aus dem offenen Betrag der Rechnung: Zahlungen füllen die Raten der Reihe nach, offen bleiben
 * also die letzten. Ist mehr offen als vereinbart, etwa nach einer zurückgenommenen Zahlung, gehört das zur ersten Rate.
 */
export function ratenStand({ installments, calledOn }: Pick<Ratenplan, "installments" | "calledOn">, open: Cents): OffeneRate[] {
  return installments.map(({ dueDate, amount }, i) => {
    const spaetere = installments.slice(i + 1).reduce((s, r) => s + r.amount, 0);
    const fehlt = Math.max(0, open - spaetere);
    return {
      nr: i + 1,
      dueDate: calledOn && calledOn < dueDate ? calledOn : dueDate,
      vereinbart: dueDate,
      amount,
      open: i === 0 ? fehlt : Math.min(amount, fehlt),
    };
  });
}

/** Die erste Rate, an der noch etwas fehlt; null, wenn alle bezahlt sind */
export const naechsteRate = (stand: readonly OffeneRate[]): OffeneRate | null => stand.find((r) => r.open > 0) ?? null;

/** Raten, deren Termin vorbei ist und an denen etwas fehlt; überfällig ab dem Tag danach, wie eine Rechnung */
export const fehlendeRaten = (stand: readonly OffeneRate[], today: string): OffeneRate[] => stand.filter((r) => r.open > 0 && r.dueDate < today);

export const summeOffen = (raten: readonly Pick<OffeneRate, "open">[]): Cents => raten.reduce((s, r) => s + r.open, 0);
