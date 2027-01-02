import { creditOffsets, offsetPairs, type OffsetRow } from "./lexware-verrechnung.ts";

type Row = OffsetRow & { type: string; status: string };

const isAdvance = (r: Row) => r.source === "lexoffice" && r.type === "downpaymentinvoice" && (r.status !== "paid" || Boolean(r.payment?.items.length));

/**
 * Kennungen der Belege aus Lexware Office, die auch bei Soll nach den Zahlungen zählen (#4638): Abschlagsrechnungen, denn vor der
 * Leistung entsteht die Steuer erst mit dem Geld (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG), und Gutschriften, mit denen eine davon
 * genau verrechnet ist: Was nie gezählt hat, mindern sie nicht.
 *
 * Doppelt zählt dabei nichts: Lexware Office zieht in der Schlussrechnung nur vollständig bezahlte Abschläge ab
 * (https://help.lexware.de/de-form/articles/661465), und Haben übernimmt sie mit dem Rest (mapSalesDocument, webSalesDocument).
 *
 * Was sich nicht klären lässt, zählt weiter nach Belegdatum, sonst fehlte ein Umsatz oder eine Gutschrift minderte zu viel:
 * - bezahlt, aber ohne Zahlungen; ob die API sie immer liefert, ist nicht dokumentiert (https://developers.lexware.io/docs/,
 *   Payments Endpoint)
 * - verrechnet, aber ohne Gutschrift in dieser Höhe, die sich darauf bezieht (offsetPairs); die Sicherung nennt den Bezug nicht
 */
export function advanceVouchers(rows: readonly Row[]): Set<string> {
  return new Set([
    ...rows.filter((r) => isAdvance(r) && creditOffsets(r).length === 0).map((r) => r.lexofficeId),
    ...offsetPairs(rows).flatMap(({ invoice, credit }) => (isAdvance(invoice) ? [invoice.lexofficeId, credit.lexofficeId] : [])),
  ]);
}
