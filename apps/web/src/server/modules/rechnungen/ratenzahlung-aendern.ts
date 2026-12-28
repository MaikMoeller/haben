import { anWerktagen, belegartWorte, hoechstensRaten, inCents, MAX_RATEN, naechsteRate, ratenProblem } from "@haben/core";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { finalInvoice } from "./dunning.ts";
import { type Invoice, listInvoices } from "./invoices.ts";
import { schreibenAblegen } from "./ratenzahlung-schreiben.ts";

/*
 * Ratenzahlung (#4065) vereinbaren, den Rest fällig stellen und aufheben. Geschrieben wird nur die Vereinbarung selbst;
 * Rechnung, Buchungen, Umsatzsteuer und Zahlungen bleiben, wie sie sind.
 */

export class RatenzahlungError extends UserError {}

export const ratenzahlungSchema = z.object({
  invoiceId: z.uuid(),
  installments: z.array(z.object({ dueDate: z.iso.date(), amount: inCents(z.number().int().positive()) })).max(MAX_RATEN),
});

export type RatenzahlungInput = z.input<typeof ratenzahlungSchema>;

type Rechnungszeile = Pick<Invoice, "id" | "status" | "kind" | "documentType" | "currency" | "factoring" | "paymentMethod">;

/** Rechnungszeile, unter `lock` gesperrt wie beim Mahnen (dunningDocument): Eine gleichzeitige Mahnung sieht die Vereinbarung oder war vorher da */
async function rechnungszeile(q: Db | Tx, invoiceId: string, lock: boolean): Promise<Rechnungszeile | undefined> {
  const { id, status, kind, documentType, currency, factoring, paymentMethod } = schema.invoices;
  const query = q.select({ id, status, kind, documentType, currency, factoring, paymentMethod }).from(schema.invoices).where(eq(id, invoiceId));
  return (await (lock ? query.for("update") : query))[0];
}

/** Was schon an der Rechnung selbst gegen Raten spricht, unabhängig vom offenen Betrag */
export function ratenHindernis({ status, currency, factoring, paymentMethod, documentType }: Omit<Rechnungszeile, "id" | "kind">): string | null {
  const { wort } = belegartWorte(documentType);
  if (status !== "final") return `Eine Ratenzahlung geht erst, wenn die ${wort} festgeschrieben ist.`;
  if (currency !== "EUR") return `Für Rechnungen in ${currency} führt Haben keine Ratenzahlung.`;
  if (factoring) return "Diese Forderung ist abgetreten; Raten vereinbart der Kunde mit dem neuen Gläubiger.";
  if (paymentMethod === "bereits_bezahlt") return `Auf dieser ${wort} steht, dass sie bereits bezahlt ist.`;
  if (paymentMethod === "lastschrift") return `Diese ${wort} ziehst du per Lastschrift ein; Raten zieht Haben nicht ein.`;
  return null;
}

/** Warum sich zu dieser Rechnung keine Ratenzahlung vereinbaren lässt, sonst null und was offen ist */
async function pruefen(q: Db | Tx, zeile: Rechnungszeile, today: string): Promise<{ problem: string | null; open: number }> {
  const { wort } = belegartWorte(zeile.documentType);
  const nein = (problem: string) => ({ problem, open: 0 });
  const hindernis = ratenHindernis(zeile);
  if (hindernis) return nein(hindernis);
  const [listed] = await listInvoices(today, zeile.id, q);
  if (zeile.kind !== "rechnung" || !listed || listed.open <= 0) return nein(`Für diese ${wort} ist nichts offen.`);
  if (listed.raten) return nein(`Zu dieser ${wort} gibt es schon eine Ratenzahlung. Heb sie zuerst auf.`);
  if (hoechstensRaten(listed.open) < 2) return nein("Offen ist nur noch ein Cent, der lässt sich nicht auf Raten verteilen.");
  if ((await finalInvoice(zeile.id, today, q))?.open !== listed.open) {
    return nein(`Zu dieser ${wort} ist noch eine Korrektur offen. Verrechne sie zuerst, dann stehen die Raten für den richtigen Betrag.`);
  }
  return { problem: null, open: listed.open };
}

/** Angaben für die Seite „Ratenzahlung vereinbaren“; null, wenn es die Rechnung nicht gibt */
export async function ratenzahlungVorschlag(invoiceId: string, today: string) {
  const zeile = await rechnungszeile(db, invoiceId, false);
  if (!zeile) return null;
  const [listed] = await listInvoices(today, invoiceId);
  return {
    id: invoiceId,
    number: listed!.number ?? "",
    documentType: listed!.documentType,
    customer: listed!.customer,
    dueDate: listed!.dueDate,
    bundesland: (await loadCompany()).bundesland,
    ...(await pruefen(db, zeile, today)),
  };
}

/** Speichert die Raten mit dem Schreiben an den Kunden, Termine an Werktagen; ihre Summe muss dem offenen Betrag in diesem Augenblick entsprechen */
export async function ratenzahlungVereinbaren(actor: string, input: RatenzahlungInput, today: string): Promise<{ id: string }> {
  const { invoiceId, installments: gewuenscht } = ratenzahlungSchema.parse(input);
  return withActor(actor, async (tx) => {
    const zeile = await rechnungszeile(tx, invoiceId, true);
    if (!zeile) throw new RatenzahlungError("Rechnung nicht gefunden.");
    const { problem, open } = await pruefen(tx, zeile, today);
    const installments = anWerktagen(gewuenscht, (await loadCompany(tx)).bundesland);
    const einwand = problem ?? ratenProblem(installments, open, today);
    if (einwand) throw new RatenzahlungError(einwand);
    const pdfSha256 = await schreibenAblegen(tx, invoiceId, installments, today);
    const [plan] = await tx
      .insert(schema.installmentPlans)
      .values({ invoiceId, installments, agreedOn: today, pdfSha256 })
      .returning({ id: schema.installmentPlans.id });
    return plan!;
  });
}

const geltende = (invoiceId: string) => and(eq(schema.installmentPlans.invoiceId, invoiceId), isNull(schema.installmentPlans.liftedOn));

/** Macht alle späteren Raten heute fällig, etwa wenn der Kunde nicht mehr zahlt; von selbst geschieht das nie */
export async function restFaelligStellen(actor: string, invoiceId: string, today: string): Promise<void> {
  await withActor(actor, async (tx) => {
    await rechnungszeile(tx, invoiceId, true);
    const raten = (await listInvoices(today, invoiceId, tx))[0]?.raten;
    if (!raten) throw new RatenzahlungError("Zu dieser Rechnung gibt es keine Ratenzahlung.");
    if (!naechsteRate(raten.stand.filter((r) => r.dueDate > today))) throw new RatenzahlungError("Es steht keine spätere Rate mehr aus.");
    await tx.update(schema.installmentPlans).set({ calledOn: today }).where(geltende(invoiceId));
  });
}

/** Aufheben geht jederzeit, danach gilt die Fälligkeit der Rechnung; die Vereinbarung und ihr Schreiben bleiben als Verlauf stehen */
export async function ratenzahlungAufheben(actor: string, invoiceId: string, today: string): Promise<void> {
  await withActor(actor, async (tx) => {
    await rechnungszeile(tx, invoiceId, true);
    await tx.update(schema.installmentPlans).set({ liftedOn: today }).where(geltende(invoiceId));
  });
}
