import { proposalOfRead, readForeignFile, type ForeignInvoiceProposal } from "./fremdrechnung.ts";
import { isCancellation } from "./fremdstorno-pruefung.ts";

/*
 * Was Haben beim Einliefern über die REST-API über die Datei sagt (#297), bevor der Nutzer sie übernimmt: Rechnung, Storno
 * oder Korrektur einer übernommenen Rechnung (#3108, nur aus einer E-Rechnung erkennbar), die stornierte oder korrigierte
 * Rechnung und die Hinweise, die auch das Formular zeigt.
 */

export type ForeignDeliveryKind = "rechnung" | "storno" | "korrektur" | "unbekannt";

export async function foreignDeliveryCheck(
  file: { bytes: Uint8Array; filename: string; mimeType: string },
  angaben: Record<string, unknown> | null,
): Promise<{ art: ForeignDeliveryKind; proposal: ForeignInvoiceProposal }> {
  const read = await readForeignFile(file);
  if (!read || read === "unlesbar") return { art: "unbekannt", proposal: await proposalOfRead(read, angaben) };
  if (!isCancellation(read.invoice)) return { art: "rechnung", proposal: await proposalOfRead(read, angaben) };
  // Storno und Korrektur übernimmt Haben nur aus der E-Rechnung; Angaben dazu gelten nicht
  const proposal = await proposalOfRead(read, null);
  return { art: proposal.korrigiert ? "korrektur" : "storno", proposal };
}
