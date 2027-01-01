import type { InvoiceListStatus } from "@haben/core";
import { invoiceTitle } from "../../../lib/invoice.ts";
import type { getInvoiceDetail } from "../../../server/functions/invoices.ts";

export type Detail = Awaited<ReturnType<typeof getInvoiceDetail>>;

export const titleOf = (invoice: Detail["invoice"]) => invoiceTitle(invoice.kind, invoice.variant, invoice.documentType);

/** Ob die Rechnung schon einmal erfolgreich per E-Mail ging; dann heißt der Knopf „Erneut senden“ */
export const versendet = (mails: Detail["mails"]) => mails.some((m) => m.kind === "rechnung" && m.ok);

/**
 * Ob die Rechnung schon beim Kunden ist: per E-Mail aus Haben versendet, von Hand als versendet markiert (#4488), beim Umzug als
 * offener Posten übernommen (docs/rechnungen-fremdsystem.md, Übernommene Rechnungen) oder von einem anderen Programm ausgestellt,
 * das sie selbst verschickt (Ausgangsrechnung hochladen, `external_source` „fremdsystem“)
 */
export const beimKunden = ({ mails, manualDispatch, invoice }: Pick<Detail, "mails" | "manualDispatch" | "invoice">) =>
  versendet(mails) || manualDispatch !== null || invoice.lexofficeVoucherId !== null || invoice.externalSource === "fremdsystem";

/**
 * Ob sich „Als versendet markieren …“ anbietet (#4488, #4555): auch bei einer Rechnung aus einem Fremdsystem, die schon als
 * beim Kunden gilt (beimKunden), aber nicht bei einer beim Umzug übernommenen
 */
export const markierbar = ({ mails, manualDispatch, invoice }: Pick<Detail, "mails" | "manualDispatch" | "invoice">) =>
  invoice.kind === "rechnung" && !versendet(mails) && manualDispatch === null && invoice.lexofficeVoucherId === null;

/**
 * Der eine nächste Schritt einer festgeschriebenen Rechnung, dessen Knopf `btn-primary` trägt (DESIGN.md, Knöpfe; #2113).
 * Überfällig mit Mahnwesen: mahnen, auch wenn die Rechnung nicht per E-Mail ging, denn sie kann auf anderem Weg beim Kunden
 * sein. Sonst senden, solange die Rechnung offen und noch nicht beim Kunden ist (beimKunden); Storno und Korrektur gehen
 * ebenso an den Kunden. Bezahlt, ausgebucht, storniert oder aufgehoben: keiner.
 */
export function naechsterSchritt({
  listStatus,
  beimKunden,
  mahnwesen,
}: {
  listStatus: InvoiceListStatus | null;
  beimKunden: boolean;
  mahnwesen: boolean;
}): "senden" | "mahnen" | null {
  if (listStatus === "ueberfaellig" && mahnwesen) return "mahnen";
  if (beimKunden) return null;
  return listStatus !== null && ZU_SENDEN.has(listStatus) ? "senden" : null;
}

const ZU_SENDEN = new Set<InvoiceListStatus>(["offen", "teilbezahlt", "ueberfaellig", "storno", "korrektur"]);
