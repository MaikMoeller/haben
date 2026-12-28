import { type Cents, fehlendeRaten, naechsteRate, type OffeneRate, type Ratenplan, ratenStand, summeOffen } from "@haben/core";
import { and, gt, inArray, isNull, lte, or } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";

/*
 * Ratenzahlung (#4065) lesen. Die eine Stelle, die aus Vereinbarung und offenem Betrag macht, was heute fällig ist: Die
 * Rechnungsliste (invoices.ts) nimmt daraus Fälligkeit und Status, das Mahnwesen (dunning.ts) den Betrag. Vereinbart und
 * aufgehoben wird in ratenzahlung-aendern.ts, das Schreiben dazu macht ratenzahlung-schreiben.ts.
 */

/** Die geltende Vereinbarung je Rechnung; am Stichtag `bis` gilt, was bis dahin vereinbart, fällig gestellt und aufgehoben war */
export async function ratenplaeneFor(invoiceIds: string[], q: Db | Tx = db, bis?: string): Promise<Map<string, Ratenplan>> {
  if (invoiceIds.length === 0) return new Map();
  const { invoiceId, agreedOn, calledOn, liftedOn, installments } = schema.installmentPlans;
  const rows = await q
    .select({ invoiceId, agreedOn, calledOn, installments })
    .from(schema.installmentPlans)
    .where(and(inArray(invoiceId, invoiceIds), bis ? and(lte(agreedOn, bis), or(isNull(liftedOn), gt(liftedOn, bis))) : isNull(liftedOn)));
  return new Map(rows.map(({ invoiceId: id, ...plan }) => [id, { ...plan, calledOn: bis && plan.calledOn && plan.calledOn > bis ? null : plan.calledOn }]));
}

export interface RatenStand extends Pick<Ratenplan, "agreedOn" | "calledOn"> {
  /** Fälligkeit auf der Rechnung; sie gilt wieder, sobald die Vereinbarung aufgehoben ist */
  faelligLautRechnung: string;
  stand: OffeneRate[];
}

/** Fälligkeit der Rechnungsliste: die der ersten Rate, an der noch etwas fehlt; ohne Vereinbarung und bezahlt die der Rechnung */
export function mitRaten(faelligLautRechnung: string, plan: Ratenplan | undefined, open: Cents): { dueDate: string; raten: RatenStand | null } {
  if (!plan) return { dueDate: faelligLautRechnung, raten: null };
  const stand = ratenStand(plan, open);
  return {
    dueDate: naechsteRate(stand)?.dueDate ?? faelligLautRechnung,
    raten: { faelligLautRechnung, agreedOn: plan.agreedOn, calledOn: plan.calledOn, stand },
  };
}

/** Die Vereinbarung zurück aus dem Stand, um ihn mit einem anderen offenen Betrag zu rechnen */
export const planAus = ({ agreedOn, calledOn, stand }: RatenStand): Ratenplan => ({
  agreedOn,
  calledOn,
  installments: stand.map(({ vereinbart, amount }) => ({ dueDate: vereinbart, amount })),
});

/** Eine fehlende Rate auf der Mahnung */
export interface GemahnteRate extends Pick<OffeneRate, "nr" | "dueDate" | "vereinbart" | "open"> {
  von: number;
}

/** Was der Kunde heute überfällig schuldet: der offene Betrag, bei einer Ratenzahlung nur die fehlenden Raten */
export interface Forderung {
  betrag: Cents;
  /** Älteste Fälligkeit darin */
  seit: string;
  raten: GemahnteRate[] | null;
}

export function faelligeForderung(invoice: { open: Cents; dueDate: string; raten: RatenStand | null }, today: string): Forderung {
  const { open, dueDate, raten } = invoice;
  if (!raten) return { betrag: dueDate < today ? open : 0, seit: dueDate, raten: null };
  const fehlend = fehlendeRaten(raten.stand, today);
  return {
    betrag: summeOffen(fehlend),
    seit: dueDate,
    raten: fehlend.map(({ nr, dueDate: termin, vereinbart, open: offen }) => ({ nr, von: raten.stand.length, dueDate: termin, vereinbart, open: offen })),
  };
}

/** Fälligkeit, die eine frühere Mahnung meint: bei einer Ratenzahlung der Termin der ersten Rate, die sie gefordert hat */
export async function gemahnteFaelligkeit(dunning: { date: string; open: Cents }, invoice: { id: string; dueDate: string }): Promise<string> {
  const plan = (await ratenplaeneFor([invoice.id], db, dunning.date)).get(invoice.id);
  if (!plan) return invoice.dueDate;
  const damalsFaellig = ratenStand(plan, 0).filter((r) => r.dueDate < dunning.date);
  return naechsteRate(ratenStand({ installments: damalsFaellig, calledOn: null }, dunning.open))?.dueDate ?? invoice.dueDate;
}
