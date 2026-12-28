import { LINE_DETAIL_MAX, leistungsdatum } from "@haben/core";
import { texts } from "@haben/dokumente/i18n";
import { BELEG_POSITIONEN_MAX } from "../../../lib/belegpositionsgrenze.ts";
import { referenzWerte } from "../../../lib/referenzen.ts";
import { MAX_INVOICE_ATTACHMENTS } from "./attachment-limit.ts";
import type { invoiceForDate } from "./recurring-invoice-for-date.ts";
import type { RecurringInvoice } from "./recurring.ts";

/**
 * Vorlagen desselben Kunden mit demselben Termin ergeben eine Rechnung (#2462), wenn alles gleich ist, was eine Rechnung
 * nur einmal hat. Ob sie Entwurf bleibt und ob sie versendet wird, entscheidet der Lauf (recurring-run.ts).
 */

/** Eine Vorlage mit ihrer Rechnung zum Termin, wie sie allein entstünde */
export interface Teil {
  vorlage: RecurringInvoice;
  rechnung: ReturnType<typeof invoiceForDate>;
}

/** Höchstlänge von Kopf- und Fußtext (draft-schema.ts) */
const TEXT_MAX = 2000;

const leistungstag = ({ issueDate, serviceFrom, serviceTo }: Teil["rechnung"]) =>
  leistungsdatum({ belegdatum: issueDate, leistungVon: serviceFrom, leistungBis: serviceTo });

/**
 * Gleiche Schlüssel dürfen auf eine Rechnung. Der Monat der Leistung gehört dazu: Die Rechnung hat nur einen Leistungstag,
 * das Ende ihres Zeitraums, und bei Soll-Versteuerung bestimmt er, wann die Umsatzsteuer aller Positionen entsteht
 * (§ 13 Abs. 1 Nr. 1 Buchst. a UStG). Endet die Jahresvorlage erst in elf Monaten, rutschte der Monat mit.
 */
export function zusammenSchluessel({ rechnung: r }: Teil): string {
  return JSON.stringify([
    r.contactId,
    r.contactPersonId,
    r.paymentMethod,
    r.sepaMandateId,
    r.paymentTermDays,
    r.format,
    r.taxTreatment,
    r.exemptionReason,
    r.taxDetails,
    r.priceMode,
    r.letterheadProfileId ?? null,
    referenzWerte(r),
    leistungstag(r).slice(0, 7),
  ]);
}

const verschiedene = (texte: string[]) => [...new Set(texte.filter(Boolean))].join("\n\n");

/** Der Zeitraum einer Vorlage, wie er unter jeder ihrer Positionen steht (§ 14 Abs. 4 Satz 1 Nr. 6 UStG) */
function zeitraumZeile({ language, issueDate, serviceFrom, serviceTo }: Teil["rechnung"]): string {
  const t = texts(language);
  return serviceFrom && serviceTo && serviceFrom !== serviceTo
    ? `${t.servicePeriod}: ${t.period(serviceFrom, serviceTo)}`
    : `${t.serviceDate}: ${t.date(serviceFrom ?? issueDate)}`;
}

/**
 * Ob vor den Positionen einer Vorlage eine Zwischensumme die davor abschließt: Die eigene zählte sonst ab der vorigen, und ohne
 * eigene Überschrift rutschten sie unter die der Vorlage davor oder in deren Paket ohne Einzelpreise (priceBundles).
 */
function brauchtSchnitt(davor: Teil["rechnung"]["lines"], lines: Teil["rechnung"]["lines"]): boolean {
  if (lines.some((line) => line.subtotalAfter)) return true;
  if (lines[0]?.heading) return false;
  // Was eine Zwischensumme schon abschließt, nimmt nichts mehr auf
  const offen = davor.slice(davor.findLastIndex((line) => line.subtotalAfter) + 1);
  return offen.some((line) => line.heading) || (offen.some((line) => line.hidePrice) && lines.some((line) => line.hidePrice));
}

/**
 * Die gemeinsame Rechnung: ihr Zeitraum spannt alle Vorlagen, jede Position nennt zusätzlich den ihrer Vorlage. Eine
 * Vorlage allein bleibt, wie sie ist.
 */
export function zusammenfassen(teile: readonly Teil[]): Teil["rechnung"] {
  const erste = teile[0]!.rechnung;
  if (teile.length === 1) return erste;
  const rechnungen = teile.map((teil) => teil.rechnung);
  const mitZeitraum = rechnungen.some((r) => r.serviceFrom);
  const lines: Teil["rechnung"]["lines"] = [];
  for (const rechnung of rechnungen) {
    const zeile = mitZeitraum ? zeitraumZeile(rechnung) : "";
    const vorige = lines.at(-1);
    if (vorige && brauchtSchnitt(lines, rechnung.lines)) lines[lines.length - 1] = { ...vorige, subtotalAfter: true };
    lines.push(...rechnung.lines.map((line) => ({ ...line, detail: [line.detail, zeile].filter(Boolean).join("\n") })));
  }
  return {
    ...erste,
    serviceFrom: mitZeitraum ? rechnungen.map((r) => r.serviceFrom ?? r.issueDate).sort()[0]! : null,
    serviceTo: mitZeitraum ? rechnungen.map(leistungstag).sort().at(-1)! : null,
    intro: verschiedene(rechnungen.map((r) => r.intro)),
    note: verschiedene(rechnungen.map((r) => r.note)),
    propertyRetention: rechnungen.some((r) => r.propertyRetention),
    groupedNumbering: rechnungen.some((r) => r.groupedNumbering),
    lines,
  };
}

/** Ob die gemeinsame Rechnung die Grenzen eines Entwurfs einhält; sonst entstehen getrennte */
export function passtAufEineRechnung(teile: readonly Teil[], anhaenge: readonly { sha256: string }[]): boolean {
  const { lines, intro, note } = zusammenfassen(teile);
  return (
    lines.length <= BELEG_POSITIONEN_MAX &&
    intro.length <= TEXT_MAX &&
    note.length <= TEXT_MAX &&
    lines.every((line) => line.detail.length <= LINE_DETAIL_MAX) &&
    new Set(anhaenge.map((anhang) => anhang.sha256)).size <= MAX_INVOICE_ATTACHMENTS
  );
}
