import { and, eq, or } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { invoiceNotWithdrawn } from "../../db/invoice-withdrawn.ts";
import { nummerGleich } from "./fremdrechnung-zeichen.ts";

/**
 * Was in Haben gegen einen Storno oder eine Korrektur zu einer Rechnung vor dem Start spricht (#2911): Die Nummer der
 * Korrektur gibt es schon, etwa weil ein zweites Fenster sie übernommen hat, oder die Rechnung (BT-25) liegt schon in Haben,
 * etwa als offener Posten aus dem Umzug. Dann steht die Forderung in Haben, nicht in den alten Büchern, und die Korrektur
 * entsteht dort zum Original (rechnungen-korrigieren.md). Gilt für Übernehmen wie für Ablegen im Archiv.
 */
export async function korrekturVorStartKonflikt(q: Db | Tx, nummer: string, rechnungNummer: string): Promise<string | null> {
  const inv = schema.invoices;
  const vorhanden = (n: string) =>
    and(or(nummerGleich(inv.number, [n]), and(eq(inv.externalSource, schema.FREMDSYSTEM), nummerGleich(inv.externalId, [n]))), invoiceNotWithdrawn(inv.id));
  const [schonDa] = await q.select({ id: inv.id }).from(inv).where(vorhanden(nummer)).limit(1);
  if (schonDa) return `Die Nummer ${nummer} gibt es in Haben schon.`;
  const [rechnung] = await q
    .select({ id: inv.id })
    .from(inv)
    .where(and(eq(inv.kind, "rechnung"), eq(inv.status, "final"), vorhanden(rechnungNummer)))
    .limit(1);
  if (rechnung) return `Die Rechnung ${rechnungNummer} liegt schon in Haben; ihren Storno oder ihre Korrektur erstellst du dort.`;
  return null;
}
