import { schema } from "../db/index.ts";
import { outgoingBySha256 } from "../modules/belege/index.ts";
import { type Invoice, neuUebernommen, ruecknahmeProblem, ruecknahmeVon } from "../modules/rechnungen/index.ts";
import { zmBerichtigungOffen } from "../modules/umsatzsteuer/index.ts";

/**
 * Übernahme an der Seite der Rechnung (#3969): ob sie zurückgenommen ist, sonst was dagegen spricht. Null, wenn die Rechnung
 * nicht aus einem Fremdsystem übernommen ist; offene Posten aus dem Umzug gehören nicht dazu.
 */
export async function uebernahmeStand(invoice: Invoice, role: string) {
  if (invoice.status !== "final" || invoice.kind !== "rechnung" || invoice.externalSource !== schema.FREMDSYSTEM || invoice.lexofficeVoucherId) return null;
  const ruecknahme = await ruecknahmeVon(invoice.id);
  if (!ruecknahme) return { zurueckgenommen: null, problem: role === "inhaber" ? await ruecknahmeProblem(invoice) : null };
  const original = invoice.pdfSha256 ?? invoice.xmlFileSha256;
  return {
    zurueckgenommen: {
      ...ruecknahme,
      /** Dieselbe Datei wartet wieder unter „Zu übernehmen“ */
      wartet: original !== null && (await outgoingBySha256(original))?.status === "offen",
      neu: await neuUebernommen(invoice),
      zm: await zmBerichtigungOffen(invoice),
    },
    problem: null,
  };
}
