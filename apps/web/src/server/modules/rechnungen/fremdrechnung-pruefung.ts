import { leistungsdatum, outgoingTaxIssues, treatmentIssues } from "@haben/core";
import { land } from "../../../lib/land.ts";
import type { Tx } from "../../db/index.ts";
import { sellerIssues, type Company, type Contact } from "../stammdaten/index.ts";
import { sphaereFehlt } from "./fremdrechnung-kostenstellen.ts";
import type { AdoptInput } from "./fremdrechnung-eingabe.ts";
import { nichtDruckbar, zeichenVerhindern } from "./fremdrechnung-zeichen.ts";
import { InvoiceError } from "./invoice-error.ts";
import { kleinunternehmerAmLeistungstag } from "./kleinunternehmer-leistung.ts";
import { versteuerungIssues } from "./versteuerung-pruefung.ts";

/** Was gegen die Übernahme spricht: Firmendaten, Versteuerung, Steuerbehandlung, Sphäre, Zeichen ohne Glyphe; die Umsatzgrenze fragt der Aufrufer */
export async function assertAdoptable(tx: Tx, company: Company, contact: Contact, input: AdoptInput, totals: { taxes: { rate: number }[] }): Promise<void> {
  const zeichen = await nichtDruckbar(input, contact.name);
  const issues = [
    ...sellerIssues(company, true).map((issue) => `Firmendaten: ${issue}`),
    ...(await versteuerungIssues(company, input.issueDate, tx, input.art)),
    ...outgoingTaxIssues(
      input.taxTreatment,
      input.taxDetails,
      company.kleinunternehmer,
      land.inland,
      await kleinunternehmerAmLeistungstag(
        company,
        input.taxTreatment,
        leistungsdatum({ belegdatum: input.issueDate, leistungVon: input.serviceFrom, leistungBis: input.serviceTo }),
        tx,
      ),
    ),
    ...treatmentIssues(
      input.taxTreatment,
      {
        rates: totals.taxes.map((t) => t.rate),
        sellerUstId: company.ustId,
        buyerUstId: contact.ustId,
        buyerCountry: contact.land,
        buyerPostalCode: contact.plz,
        buyerVatTerritory: contact.vatTerritory,
        foreignPlace: input.taxDetails?.foreignPlace,
        exemptionReason: input.exemptionReason,
      },
      land.inland,
    ),
    ...(await sphaereFehlt(tx, company, input)),
    ...(zeichen.length > 0 && (await zeichenVerhindern(tx)) ? zeichen : []),
  ];
  if (issues.length > 0) throw new InvoiceError(`Noch nicht bereit: ${issues.join(", ")}.`);
}
