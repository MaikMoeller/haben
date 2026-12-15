import { formatEuro, type PrivateUse, type ScheduleYear } from "@haben/core";

/** Was die Liste der Anlagen von einer Anlage braucht (listAssets) */
export interface ListenAnlage {
  /** Zeile des Plans im Jahr, null ohne AfA */
  year: Pick<ScheduleYear, "depreciation" | "specialDepreciation" | "disposal"> | null;
  closing: number | null;
  /** Im Jahr etwas zu buchen und noch nicht gebucht */
  pending: boolean;
  bookedYears: number[];
  privateUse: PrivateUse | null;
  privateUseYear: { months: number[]; withdrawal: number; vat: number } | null;
}

/**
 * Anlagen des Jahres: mit AfA, mit Buchwert, privat genutzt oder mit offener oder gebuchter Buchung im Jahr. Ein Fahrrad
 * nach dem Ende der AfA hat noch Umsatzsteuer auf die Privatnutzung (#530), ein Pkw seine Entnahme, eine abgeschriebene
 * Anlage ihren Abgang als Entnahme; „AfA … buchen“ zählt sie mit, und danach steht sie mit „Gebucht“ da.
 */
export function sichtbareAnlagen<A extends ListenAnlage>(anlagen: A[], jahr: number): A[] {
  return anlagen.filter(
    (a) => a.year !== null || (a.closing !== null && a.closing > 0) || (a.privateUseYear?.months.length ?? 0) > 0 || a.pending || a.bookedYears.includes(jahr),
  );
}

/**
 * Warum eine Anlage im Jahr offen ist, null wenn nichts zu buchen ist. Ohne AfA bleibt die Privatnutzung, beim Fahrrad
 * nach der AfA nur die Umsatzsteuer (#530), oder die Entnahme beim Abgang.
 */
export function offenGrund(anlage: ListenAnlage): string | null {
  if (!anlage.pending) return null;
  const y = anlage.year;
  if (y && (y.depreciation || y.specialDepreciation || y.disposal)) return "AfA nicht gebucht";
  const p = anlage.privateUseYear;
  return p && (p.withdrawal || p.vat) ? "Privatnutzung nicht gebucht" : "Entnahme nicht gebucht";
}

/** Privatnutzung des Jahres hinter der Art; beim Fahrrad gibt es keine Entnahme, nur Umsatzsteuer (#530) */
export function privatnutzungText(anlage: ListenAnlage): string {
  const jahr = anlage.privateUseYear;
  if (!jahr || jahr.months.length === 0) return "";
  return anlage.privateUse?.vehicle === "fahrrad"
    ? ` · Privatnutzung, Umsatzsteuer ${formatEuro(jahr.vat)}`
    : ` · Privatnutzung ${formatEuro(jahr.withdrawal)}`;
}
