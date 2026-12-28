import { type Cents, formatEuro, formatQuantityWithUnit, lineAmount, type Millis, roundHalfAwayFromZero } from "@haben/core";

/* Was Beleg, Kontakt und Rechnung zu Weiterberechnungen zeigen (#1519) */

interface Shown {
  contactName: string;
  quantity: Millis;
  unit: string;
  description: string;
  costCents: Cents;
  unitPriceCents: Cents;
  invoiceId: string | null;
  invoiceNumber: string | null;
}

/** Verkaufspreis der ganzen Menge, netto, wie ihn die Rechnung rechnet */
export const rechargeAmount = (r: Pick<Shown, "quantity" | "unitPriceCents">): Cents => lineAmount(r.quantity, r.unitPriceCents);

export const rechargeAmounts = (recharges: readonly Pick<Shown, "quantity" | "unitPriceCents">[]): Cents =>
  recharges.reduce((sum, r) => sum + rechargeAmount(r), 0);

/** „5 Stk. Access Point“ */
export const rechargeTitle = (r: Pick<Shown, "quantity" | "unit" | "description">) => `${formatQuantityWithUnit(r.quantity, r.unit)} ${r.description}`;

/** Vorschlag für den Verkaufspreis je Einheit: der Kostenanteil, auf die Menge verteilt; null, solange eines von beiden fehlt */
export function suggestedUnitPrice(costCents: Cents | null, quantity: Millis | null): Cents | null {
  if (!costCents || !quantity) return null;
  return roundHalfAwayFromZero((costCents * 1000) / quantity);
}

/** Vom Aufwand des Belegs noch keinem Kunden zugeordnet */
export const freeCost = (cost: Cents, recharges: readonly Pick<Shown, "costCents">[]): Cents => cost - recharges.reduce((sum, r) => sum + r.costCents, 0);

/** Stand am Beleg. Weiterberechnet ist, was auf einer Rechnung steht, auch im Entwurf; der Rest darf eigene Kosten bleiben und ist keine Warnung */
export function rechargeStand(cost: Cents, recharges: readonly Pick<Shown, "costCents" | "invoiceId">[]): string {
  if (recharges.length === 0) return `Bis zu ${formatEuro(cost)} Kosten lassen sich weiterberechnen`;
  const billed = recharges.reduce((sum, r) => sum + (r.invoiceId ? r.costCents : 0), 0);
  const free = freeCost(cost, recharges);
  const open = cost - billed - free;
  if (billed >= cost) return "Vollständig weiterberechnet";
  return [
    `${formatEuro(billed)} von ${formatEuro(cost)} Kosten weiterberechnet`,
    open > 0 && `${formatEuro(open)} noch abzurechnen`,
    free > 0 && `${formatEuro(free)} frei`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** „Rechnung 2026-004“ oder „Rechnungsentwurf“, für Hinweise im Satz */
export const rechargeInvoiceName = (r: Pick<Shown, "invoiceNumber">) => (r.invoiceNumber ? `Rechnung ${r.invoiceNumber}` : "Rechnungsentwurf");

/** Der Beleg hinter einem Posten: „Netzbedarf Vogel GmbH, NV-118“ */
export const rechargeSource = (r: { supplierName: string | null; documentNumber: string | null }) =>
  [r.supplierName || "ohne Lieferant", r.documentNumber].filter(Boolean).join(", ");

type Cancelled = Pick<Shown, "contactName" | "invoiceId" | "invoiceNumber" | "quantity" | "unitPriceCents">;

/** Was ein Storno des Belegs mit seinen Weiterberechnungen macht, für die Rückfrage; null, wenn es keine gibt */
export function rechargesOnCancellation(recharges: readonly Cancelled[]): string | null {
  if (recharges.length === 0) return null;
  const open = recharges.filter((r) => !r.invoiceId);
  const amount = `${formatEuro(rechargeAmounts(open))} netto`;
  const lapses =
    open.length === 1
      ? `Die offene Weiterberechnung an ${open[0]!.contactName} über ${amount} entfällt.`
      : open.length > 1 && `${open.length} offene Weiterberechnungen über zusammen ${amount} entfallen.`;
  const invoices = new Map(recharges.flatMap((r) => (r.invoiceId ? [[r.invoiceId, `${rechargeInvoiceName(r)} an ${r.contactName}`] as const] : [])));
  const stays = invoices.size > 0 && `Bestehen bleibt: ${[...invoices.values()].join(", ")}. Prüfe danach, ob du das noch so berechnen willst.`;
  return [lapses, stays].filter(Boolean).join(" ");
}
