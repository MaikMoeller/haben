import { addDays, type Cents, formatEuro } from "@haben/core";
import type { StatementFormat } from "./types.ts";

function germanDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

/** Dateien ohne Zeitraum und Anfangssaldo: Als Beginn gilt der erste Umsatz (`finish` in common.ts), davor kann es ruhig gewesen sein */
const OHNE_BEGINN: ReadonlySet<StatementFormat> = new Set([
  "n26-csv",
  "c24-csv",
  "commerzbank-csv",
  "bw-bank-csv",
  "easybank-xlsx",
  "accountable-xlsx",
  "csv-zuordnung",
]);

/** Ob ein Import dieses Formats sagt, ab wann er alle Umsätze enthält */
export const nenntBeginn = (format: string): boolean => !OHNE_BEGINN.has(format as StatementFormat);

/** Ein Import für `lueckenlosBis`; ein Saldo ist null, wenn er ihn nicht nennt */
export interface Importzeitraum {
  /** null, wenn er weder einen Zeitraum noch einen Umsatz hat */
  von: string | null;
  /** Ob er seinen Beginn nennt (`nenntBeginn`), sonst ist `von` der Tag seines ersten Umsatzes */
  vonGenannt: boolean;
  bis: string;
  anfang: Cents | null;
  ende: Cents | null;
}

/**
 * Ob zwischen zwei Importen nichts fehlt: Der zweite beginnt am Tag danach oder früher, oder der Saldo blieb gleich. Kennt einer
 * den Saldo nicht, entscheidet der genannte Beginn; ohne ihn lässt sich nichts prüfen, dann gilt er als anschließend.
 */
function schliesstAn(davor: Importzeitraum, { von, vonGenannt, bis, anfang }: Importzeitraum): boolean {
  if (bis <= davor.bis || (von !== null && von <= addDays(davor.bis, 1))) return true;
  return anfang !== null && davor.ende !== null ? anfang === davor.ende : von === null || !vonGenannt;
}

/**
 * Bis zu welchem Tag die Umsätze ab `seit` ohne Lücke da sind (#4064): Vor der ersten Lücke ist Schluss, auch wenn spätere Tage
 * da sind. null, wenn schon der Anfang fehlt.
 */
export function lueckenlosBis(importe: readonly Importzeitraum[], seit: string): string | null {
  const folge = importe.toSorted((a, b) => (a.von ?? a.bis).localeCompare(b.von ?? b.bis));
  // let: Jeder Import setzt den Stand fort, bis einer nicht mehr anschließt
  let stand: Importzeitraum | null = null;
  for (const i of folge) {
    if ((i.von ?? i.bis) > seit && !(stand ? schliesstAn(stand, i) : i.von === null)) break;
    if (!stand || i.bis >= stand.bis) stand = i;
  }
  return stand?.bis ?? null;
}

/** Saldenprüfung: Anfangssaldo des neuen Imports muss dem Endsaldo des vorigen entsprechen. */
export function checkBalanceContinuity(
  previous: { closingBalance?: Cents; periodTo?: string } | null,
  next: { openingBalance?: Cents; periodFrom?: string; periodTo?: string },
): { ok: boolean; message?: string; hinweis?: string } {
  if (previous === null) {
    return { ok: true, message: "Erster Import für dieses Konto; es gibt keinen Endsaldo zum Vergleich." };
  }
  if (previous.closingBalance === undefined || next.openingBalance === undefined) {
    const missing = previous.closingBalance === undefined ? "Der vorige Import nennt keinen Endsaldo" : "Dieser Import nennt keinen Anfangssaldo";
    return { ok: true, message: `${missing}; die Salden können nicht geprüft werden.` };
  }
  if (previous.closingBalance === next.openingBalance) return { ok: true };
  // Überlappende Zeiträume: Salden sind erst nach Abzug der Dubletten vergleichbar. Ein leerer Auszug hat
  // keinen Anfang, aber ein Ende; für ihn zählt das Enddatum als Zeitpunkt.
  const nextStart = next.periodFrom ?? next.periodTo;
  if (previous.periodTo && nextStart && nextStart <= previous.periodTo) {
    return {
      ok: true,
      hinweis: `Der Zeitraum überschneidet sich mit einem vorhandenen Import (bis ${germanDate(previous.periodTo)}); die Salden können nicht direkt verglichen werden.`,
    };
  }
  const since = previous.periodTo ? ` (Stand ${germanDate(previous.periodTo)})` : "";
  const diff = next.openingBalance - previous.closingBalance;
  return {
    ok: false,
    message: `Lücke: Anfangssaldo ${formatEuro(next.openingBalance)} passt nicht zum Endsaldo ${formatEuro(previous.closingBalance)}${since} des vorigen Imports. Differenz ${formatEuro(diff)}; vermutlich fehlen Umsätze dazwischen.`,
  };
}
