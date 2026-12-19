import { kleinunternehmerBeiLeistung, type Leistungsangabe, type TaxTreatment } from "@haben/core";
import type { IncomingInvoice } from "@haben/dokumente";
import { kleinunternehmerStand, loadCompany } from "../stammdaten/index.ts";
import type { ForeignInvoiceProposal } from "./fremdrechnung.ts";
import type { ForeignInvoiceAngaben } from "./fremdrechnung-angaben.ts";

/** Steuerkategorie der E-Rechnung (UNCL 5305) und die Behandlung, die Haben dafür vorschlägt; der Nutzer bestätigt sie */
const TREATMENT_OF_CATEGORY: Record<string, TaxTreatment> = { AE: "reverse_charge", K: "ig_lieferung", G: "ausfuhr", E: "steuerfrei", O: "drittland" };

/**
 * Vorschlag für die Behandlung aus der E-Rechnung. Ein Kleinunternehmer wählt eine Auslandsleistung selbst, weil der
 * Leistungsort ausdrücklich zu bestätigen ist; vorgeschlagen ist § 19 UStG, außer die Leistung stammt aus einem Jahr vor dem
 * Wechsel zum Kleinunternehmer (#2938): Dann gilt die Kategorie wie bei einer regelbesteuerten Firma. Kategorie E bei einer
 * heute regelbesteuerten Firma ist § 19, wenn die Leistung noch darunter fällt (#2014, `kleinunternehmerBeiLeistung`), sonst
 * steuerfrei nach § 4. AE mit deutscher USt-IdNr. des Kunden ist eine Bauleistung im Inland (§ 13b Abs. 5 UStG, #1934).
 */
export async function proposedTreatment(
  invoice: IncomingInvoice,
  kleinunternehmer: boolean,
  leistung: Leistungsangabe = { belegdatum: invoice.issueDate, leistungVon: invoice.serviceFrom, leistungBis: invoice.serviceTo },
): Promise<TaxTreatment> {
  const unter19 = () => kleinunternehmerStand().then((stand) => kleinunternehmerBeiLeistung(stand, leistung));
  if (kleinunternehmer && (await unter19())) return "kleinunternehmer";
  const category = invoice.taxes.map((t) => TREATMENT_OF_CATEGORY[t.category]).find((t) => t !== undefined);
  if (category === "reverse_charge" && invoice.buyer?.vatId?.replace(/\s/g, "").toUpperCase().startsWith("DE")) return "bauleistung_13b";
  if (category === "steuerfrei" && !kleinunternehmer && (await unter19())) return "kleinunternehmer";
  return category ?? "regulaer";
}

/**
 * Nennt die Datei keinen Leistungszeitraum, aber die REST-API, richtet sich die vorgeschlagene Behandlung nach diesem Zeitraum
 * (#2938), wie bei „Alle eindeutigen übernehmen“ (fremdrechnung-eindeutig-datei.ts). Vor `mitAngaben`, damit dessen Hinweise
 * die Angaben mit dieser Behandlung vergleichen; den Zeitraum führt `mitAngaben` ebenso zusammen.
 */
export async function behandlungNachAngaben(
  invoice: IncomingInvoice,
  vorschlag: ForeignInvoiceProposal,
  angaben: Pick<ForeignInvoiceAngaben, "serviceFrom" | "serviceTo"> | null,
): Promise<TaxTreatment> {
  const leistungVon = angaben?.serviceFrom ?? null;
  const leistungBis = angaben?.serviceTo ?? null;
  if (vorschlag.cancels || invoice.serviceFrom || invoice.serviceTo || (!leistungVon && !leistungBis)) return vorschlag.taxTreatment;
  return proposedTreatment(invoice, (await loadCompany()).kleinunternehmer, { belegdatum: invoice.issueDate, leistungVon, leistungBis });
}
