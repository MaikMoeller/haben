import { db, type Db, type Tx } from "../../db/index.ts";
import { findCostCenters, ohneSphaere, loadCostCenterCodes, SPHAERE_ANLEGEN, type CostCenterAssignment, type CostCenterCodes } from "../kostenstellen/index.ts";
import type { Company } from "../stammdaten/index.ts";
import type { ForeignInvoiceProposal } from "./fremdrechnung.ts";
import type { RebuiltInvoice } from "./positionen-nachbilden.ts";

/*
 * KOST1 und KOST2 einer Rechnung aus dem Fremdsystem (#3806): eine Wahl für die ganze Rechnung, an jeder Position, damit
 * Buchung, Zahlung, Storno und Korrektur ihr folgen wie bei einer eigenen Rechnung (rechnungs-kostenstellen.ts).
 */

/**
 * Der Vorschlag mit den Kostenstellen, deren Kennungen ein Fremdsystem über die REST-API nennt. Beim Einliefern gab es sie;
 * ist eine seither archiviert, bleibt das Feld leer, und der Grund steht als Hinweis da. Storno und Korrektur erben die der Rechnung.
 */
export async function mitKostenstellen(proposal: ForeignInvoiceProposal, codes: Partial<CostCenterCodes>): Promise<ForeignInvoiceProposal> {
  if (proposal.cancels || proposal.korrigiert || proposal.vorStart || (!codes.kost1 && !codes.kost2)) return proposal;
  const { assignment, issues } = await findCostCenters(db, codes);
  return { ...proposal, ...assignment, warnings: [...proposal.warnings, ...issues.map(({ message }) => message)] };
}

/** Mit Sphären ist eine KOST1 mit Sphäre Pflicht wie beim Festschreiben (#3325); leer = nichts fehlt oder Sphären sind aus */
export async function sphaereFehlt(q: Db | Tx, company: Company, { kost1Id }: CostCenterAssignment): Promise<string[]> {
  const problem = await ohneSphaere(q, company, [{ ort: "Rechnung", kost1Id }]);
  return problem ? [`${problem}; wähle im Formular unter „Kostenstellen“ eine KOST1 mit Sphäre. ${SPHAERE_ANLEGEN}`] : [];
}

/** Die Positionen mit der Wahl aus dem Formular; sperrt die Kostenstellen (ohne `sperren` nur lesend) und lehnt unbekannte und archivierte ab */
export async function zugeordnetePositionen(
  tx: Tx,
  lines: RebuiltInvoice["lines"],
  { kost1Id, kost2Id }: CostCenterAssignment,
  sperren = true,
): Promise<RebuiltInvoice["lines"]> {
  // Der Rückgabewert bleibt ungenutzt, die Zeile nicht: Sie sperrt vor dem ersten Audit-Eintrag, sonst verklemmt sich (Deadlock),
  // wer die Kostenstelle gerade ändert (#1978), und lehnt eine inzwischen archivierte ab
  await loadCostCenterCodes(tx, { kost1Id, kost2Id }, { sperren });
  return lines.map((line) => ({ ...line, kost1Id, kost2Id }));
}
