import { eq } from "drizzle-orm";
import { formatDate } from "../../../lib/format.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { periodReported } from "../buchhaltung/index.ts";
import { DocumentError } from "./document-error.ts";

/** Nummer der selbst ausgestellten Gutschrift (#1208), zu der dieser Beleg gehört; null = von einem Lieferanten */
export async function selfBillingNumber(documentId: string, q: Db | Tx = db): Promise<string | null> {
  const [row] = await q.select({ number: schema.selfBillings.number }).from(schema.selfBillings).where(eq(schema.selfBillings.documentId, documentId));
  return row?.number ?? null;
}

/**
 * Datum der Gegenbuchung, wenn der Lieferant der Gutschrift widersprochen hat: der Tag des Widerspruchs. Er wirkt „erst in dem
 * Besteuerungszeitraum, in dem er erklärt wird“, auch für den Vorsteuerabzug (UStAE 14.3 Abs. 4; § 14 Abs. 2 Satz 6 UStG). Ist
 * dieser Zeitraum schon gemeldet, der Tag des Stornos wie bei jedem Beleg.
 */
export async function objectionDate(tx: Tx, doc: { id: string; documentDate: string | null }, objectedOn: string, todayDate: string): Promise<string> {
  if (!(await selfBillingNumber(doc.id, tx))) throw new DocumentError("Einen Widerspruch gibt es nur bei einer Gutschrift, die du geschrieben hast.");
  if (objectedOn > todayDate) throw new DocumentError("Der Widerspruch darf nicht in der Zukunft liegen.");
  if (doc.documentDate && objectedOn < doc.documentDate) throw new DocumentError("Der Widerspruch darf nicht vor dem Datum der Gutschrift liegen.");
  return (await periodReported(tx, objectedOn)) ? todayDate : objectedOn;
}

/** Der Widerspruch steht mit seinem Tag im Grund des Stornos, auch wenn die Gegenbuchung ein anderes Datum trägt */
export const objectionReason = (objectedOn: string, reason: string) => `Widerspruch vom ${formatDate(objectedOn)}${reason ? `. ${reason}` : ""}`;
