import { withActor } from "../../db/actor.ts";
import { listCostCenters } from "../kostenstellen/index.ts";
import { contactPersonProblem } from "../stammdaten/index.ts";
import { lockConfirmationBilling } from "./delivery-note-billed.ts";
import { draftInputOf } from "./external-reference.ts";
import { InvoiceError } from "./invoice-error.ts";
import { draftSchema } from "./draft-schema.ts";
import { assertCustomer, insertDraft } from "./invoice-drafts.ts";
import { replacementProblem } from "./invoice-replacement.ts";
import { getInvoice, type Invoice } from "./invoices.ts";
import { ohneAlteErloeskonten } from "./rechnungs-erloeskonten.ts";
import { uebernommeneBankverbindung } from "./beleg-bankverbindung.ts";
import { uebernommenesMarkenprofil } from "./beleg-markenprofil.ts";
import { ohneWertePflichtfelder } from "./pflichtfeld-pruefung.ts";
import { mitVorlage } from "./beleg-platzhalter.ts";

/** Warum sich eine Rechnung nicht kopieren lässt; null = sie lässt sich kopieren */
function copyProblem(invoice: Pick<Invoice, "kind" | "variant">): string | null {
  if (invoice.kind !== "rechnung") return "Stornorechnungen und Korrekturen lassen sich nicht kopieren.";
  if (invoice.variant !== null) return "Abschlags- und Schlussrechnungen lassen sich nicht kopieren; sie entstehen aus dem Angebot.";
  return null;
}

/**
 * Kopie für die nächste ähnliche Rechnung oder gezielter Ersatz derselben Leistung.
 * Anhänge bleiben am ursprünglichen Beleg. Nur beim Austausch werden Leistungszeitraum, Angebot und Kurs übernommen.
 */
export async function copyInvoice(actor: string, id: string, today: string, { replacement = false }: { replacement?: boolean } = {}): Promise<Invoice> {
  const data = await getInvoice(id);
  if (!data) throw new InvoiceError("Rechnung nicht gefunden.");
  const { invoice, lines } = data;
  const problem = copyProblem(invoice);
  if (problem) throw new InvoiceError(problem);
  if (replacement && invoice.status !== "final") throw new InvoiceError("Ein Entwurf kann keine ausgestellte Rechnung ersetzen.");
  const paid = invoice.paymentMethod === "bereits_bezahlt";
  const vorlage = draftInputOf(invoice, lines);
  // Eine Kopie berechnet eine neue Leistung: ohne Bezug zu den Lieferscheinen, ohne deren Nummer (BT-16, #3546) und den Wareneingang dazu (BT-15)
  const ohneLieferscheine =
    !replacement && lines.some((line) => line.deliveryNoteId)
      ? { lines: vorlage.lines.map((line) => ({ ...line, deliveryNoteId: null })), despatchAdviceReference: "", receivingAdviceReference: "" }
      : {};
  return withActor(actor, async (tx) => {
    // Sonst berechnete die Bestätigung oder ein Lieferschein dieselbe Lieferung gleichzeitig
    if (replacement && (invoice.orderConfirmationId || lines.some((line) => line.deliveryNoteId))) await lockConfirmationBilling(tx);
    await assertCustomer(tx, invoice.contactId);
    const personActive = (await contactPersonProblem(tx, invoice.contactId, invoice.contactPersonId)) === null;
    const input = draftSchema.parse({
      ...vorlage,
      ...ohneLieferscheine,
      // Mit Platzhaltern, wie im Entwurf des Originals, nicht mit dessen Werten (#1334)
      ...mitVorlage(invoice),
      contactPersonId: personActive ? invoice.contactPersonId : null,
      bankverbindungId: await uebernommeneBankverbindung(tx, invoice),
      letterheadProfileId: await uebernommenesMarkenprofil(tx, invoice),
      // Eine Abtretung gilt für dieselbe Forderung im Austausch, eine neue Rechnung beginnt ohne Abtretung.
      factoring: replacement ? invoice.factoring : null,
      issueDate: today,
      serviceFrom: replacement ? invoice.serviceFrom : null,
      serviceTo: replacement ? invoice.serviceTo : null,
      exchangeRate: null,
      exchangeRateDate: null,
      paymentMethod: paid && !replacement ? "ueberweisung" : invoice.paymentMethod,
      paidVia: replacement ? invoice.paidVia : null,
      paidOn: replacement ? invoice.paidOn : null,
      quoteId: replacement ? invoice.quoteId : null,
      advanceType: null,
      replacesInvoiceId: replacement ? invoice.id : null,
      attachmentsInEInvoice: false,
      deducts: [],
    });
    // Eine Seriennummer gehört zur berechneten Leistung; die nächste hat ihre eigene (#1142)
    if (!replacement) input.lines = await ohneWertePflichtfelder(tx, input.lines);
    if (!replacement && (input.defaultKost1Id || input.defaultKost2Id || input.lines.some((line) => line.kost1Id || line.kost2Id))) {
      const aktiv = new Set((await listCostCenters(tx)).filter((k) => !k.archivedAt).map((k) => k.id));
      if (input.defaultKost1Id && !aktiv.has(input.defaultKost1Id)) input.defaultKost1Id = null;
      if (input.defaultKost2Id && !aktiv.has(input.defaultKost2Id)) input.defaultKost2Id = null;
      for (const line of input.lines) {
        if (line.kost1Id && !aktiv.has(line.kost1Id)) line.kost1Id = null;
        if (line.kost2Id && !aktiv.has(line.kost2Id)) line.kost2Id = null;
      }
    }
    if (!replacement) await ohneAlteErloeskonten(tx, input.lines);
    // Die Ersatzrechnung berechnet dieselben Positionen der Auftragsbestätigung (#2828), sonst rechnete die Bestätigung doppelt
    const draft = await insertDraft(tx, input, replacement ? { orderConfirmationId: invoice.orderConfirmationId } : {});
    if (replacement) {
      const problem = await replacementProblem(draft, invoice, tx);
      if (problem) throw new InvoiceError(`${problem}.`);
    }
    return draft;
  });
}
