import { and, eq, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import { today } from "../../today.ts";
import { melden, WEBHOOK_ACTOR } from "../webhooks/index.ts";
import { cancelledIds } from "./cancelled-invoices.ts";
import { invoiceListFields, invoiceListQuery, withListStatus } from "./invoices.ts";

/**
 * Abgleich für das Webhook-Ereignis rechnung.bezahlt (#3186). Bezahlt ergibt sich aus Bank, Kasse, Verrechnung und mehr;
 * statt jeden dieser Wege meldet der Abgleich im Takt des Zustellers jede Rechnung einmal, sobald ihr Status „bezahlt“ ist
 * wie in der Rechnungsliste. webhook_bezahlt merkt sich gemeldete Rechnungen, auch ohne Abonnenten: Ein später angelegter
 * Webhook bekommt so keine alten Zahlungen. Gleichzeitige Abgleiche mehrerer App-Container trägt nur einer ein.
 * Gibt die Zahl der Rechnungen zurück, für die eine Zustellung entstand.
 */
export async function bezahltMelden(): Promise<number> {
  const i = schema.invoices;
  // Eine stornierte Rechnung wird nie mehr bezahlt; ohne sie zu lesen, wertet der Takt nicht jedes Mal alle alten Stornos aus
  const offen = and(
    eq(i.status, "final"),
    eq(i.kind, "rechnung"),
    sql`not exists (select 1 from webhook_bezahlt b where b.invoice_id = ${i.id})`,
    sql`${i.id} not in (${cancelledIds})`,
  );
  const bezahlt = (await withListStatus(await invoiceListQuery(invoiceListFields, offen), today())).filter((r) => r.listStatus === "bezahlt");
  if (bezahlt.length === 0) return 0;
  return withActor(WEBHOOK_ACTOR, async (tx) => {
    const neu = await tx
      .insert(schema.webhookBezahlt)
      .values(bezahlt.map((r) => ({ invoiceId: r.id })))
      .onConflictDoNothing()
      .returning({ invoiceId: schema.webhookBezahlt.invoiceId });
    // Nacheinander: alle Meldungen laufen in derselben Transaktion
    const zustellungen: number[] = [];
    for (const { invoiceId } of neu) zustellungen.push(await melden(tx, "rechnung.bezahlt", invoiceId));
    return zustellungen.filter((n) => n > 0).length;
  });
}
