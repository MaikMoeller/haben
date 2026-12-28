import { formatEuro, inCents, invoiceLineInputSchema, LINE_UNIT_PRICE_MAX } from "@haben/core";
import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import { assertCustomer } from "../rechnungen/index.ts";
import { assertKnownUnit } from "../stammdaten/index.ts";
import { rechargeableCost } from "./aufwand.ts";
import { RechargeError } from "./fehler.ts";
import { onActiveInvoice } from "./lesen.ts";

/*
 * Weiterberechnungen anlegen, ändern und löschen (#1519). Der Kostenanteil gilt für die ganze Menge; alle Anteile eines
 * Belegs zusammen übersteigen den Aufwand nicht, den er gebucht hat. Damit zwei gleichzeitige Eingaben die Grenze nicht
 * gemeinsam überschreiten, sperrt jede zuerst den Beleg. An der Buchung des Belegs ändert sich nichts.
 */

const { description, quantity, unit } = invoiceLineInputSchema.shape;

export const rechargeSchema = z.object({
  contactId: z.uuid("Kunde fehlt"),
  description,
  quantity,
  unit,
  /** Anteil am gebuchten Aufwand, für die ganze Menge */
  costCents: inCents(z.number().int("Kostenanteil in ganzen Cent").min(1, "Kostenanteil fehlt")),
  /** Verkaufspreis je Einheit, netto */
  unitPriceCents: inCents(z.number().int("Verkaufspreis in ganzen Cent").min(1, "Verkaufspreis fehlt").max(LINE_UNIT_PRICE_MAX, "Verkaufspreis zu hoch")),
});

export type RechargeInput = z.input<typeof rechargeSchema>;

/** Sperrt den Beleg und liefert den Aufwand, den er weiterzuberechnen erlaubt */
async function lockDocumentCost(tx: Tx, documentId: string): Promise<number> {
  const [document] = await tx.select({ id: schema.documents.id }).from(schema.documents).where(eq(schema.documents.id, documentId)).for("update");
  if (!document) throw new RechargeError("Beleg nicht gefunden.");
  const cost = await rechargeableCost(tx, documentId);
  if (cost === null)
    throw new RechargeError(
      "Weiterberechnen lässt sich nur der Aufwand eines gebuchten Belegs. Entwürfe, stornierte Belege, Anlagegüter und Gutschriften haben keinen.",
    );
  return cost;
}

/** Lehnt ab, was über den Aufwand des Belegs hinausgeht; beim Ändern zählt der bisherige Anteil nicht mit */
async function assertWithinCost(tx: Tx, documentId: string, cost: number, costCents: number, exceptId?: string): Promise<void> {
  const r = schema.documentRecharges;
  const [row] = await tx
    .select({ assigned: sql<string>`coalesce(sum(${r.costCents}), 0)` })
    .from(r)
    .where(and(eq(r.documentId, documentId), exceptId ? ne(r.id, exceptId) : undefined));
  const free = cost - Number(row!.assigned);
  if (costCents <= free) return;
  throw new RechargeError(
    free > 0
      ? `Der Kostenanteil ist zu hoch: Vom Aufwand des Belegs (${formatEuro(cost)}) sind noch ${formatEuro(free)} frei.`
      : `Der Aufwand des Belegs (${formatEuro(cost)}) ist schon ganz aufgeteilt.`,
  );
}

/**
 * Sperrt die Weiterberechnung und lehnt ab, wenn sie auf einer Rechnung steht, die gilt. Die Rechnung liest eine zweite
 * Abfrage: In der ersten stammte sie noch von vor dem Warten auf eine Abrechnung, die gerade läuft.
 */
async function lockOpenRecharge(tx: Tx, id: string): Promise<{ contactId: string }> {
  const r = schema.documentRecharges;
  const [locked] = await tx.select({ id: r.id }).from(r).where(eq(r.id, id)).for("update");
  if (!locked) throw new RechargeError("Weiterberechnung nicht gefunden.");
  const [row] = await tx
    .select({ contactId: r.contactId, billed: onActiveInvoice, number: schema.invoices.number, status: schema.invoices.status })
    .from(r)
    .leftJoin(schema.invoices, eq(schema.invoices.id, r.invoiceId))
    .where(eq(r.id, id));
  const recharge = row!;
  if (recharge.billed) {
    throw new RechargeError(
      recharge.status === "draft"
        ? "Die Weiterberechnung steht auf einem Rechnungsentwurf. Lösche den Entwurf, dann lässt sie sich wieder ändern."
        : `Die Weiterberechnung ist mit der Rechnung ${recharge.number} abgerechnet. Erst ein Storno der Rechnung macht sie wieder änderbar.`,
    );
  }
  return recharge;
}

export async function createRecharge(actor: string, documentId: string, input: RechargeInput): Promise<string> {
  const data = rechargeSchema.parse(input);
  return withActor(actor, async (tx) => {
    const cost = await lockDocumentCost(tx, documentId);
    await assertWithinCost(tx, documentId, cost, data.costCents);
    await assertCustomer(tx, data.contactId);
    await assertKnownUnit(data.unit, tx);
    const [created] = await tx
      .insert(schema.documentRecharges)
      .values({ ...data, documentId, createdBy: actor })
      .returning({ id: schema.documentRecharges.id });
    return created!.id;
  });
}

export async function updateRecharge(actor: string, id: string, input: RechargeInput): Promise<void> {
  const data = rechargeSchema.parse(input);
  const r = schema.documentRecharges;
  await withActor(actor, async (tx) => {
    const [peek] = await tx.select({ documentId: r.documentId }).from(r).where(eq(r.id, id));
    if (!peek) throw new RechargeError("Weiterberechnung nicht gefunden.");
    // Erst der Beleg, dann die Zeile, wie beim Anlegen
    const cost = await lockDocumentCost(tx, peek.documentId);
    const current = await lockOpenRecharge(tx, id);
    await assertWithinCost(tx, peek.documentId, cost, data.costCents, id);
    // Der bisherige Kunde bleibt, auch wenn er inzwischen archiviert ist; ein anderer muss wählbar sein
    if (current.contactId !== data.contactId) await assertCustomer(tx, data.contactId);
    await assertKnownUnit(data.unit, tx);
    await tx
      .update(r)
      .set({ ...data, updatedAt: sql`now()` })
      .where(eq(r.id, id));
  });
}

export async function deleteRecharge(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    await lockOpenRecharge(tx, id);
    await tx.delete(schema.documentRecharges).where(eq(schema.documentRecharges.id, id));
  });
}
