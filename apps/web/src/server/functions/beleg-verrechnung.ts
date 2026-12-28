import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware, readMiddleware } from "../middleware.ts";
import {
  listSettlements,
  openAmount,
  reversalSchema,
  reverseSettlement,
  settleDocuments,
  settlementCandidates,
  settlementSchema,
  settleWithTopUp,
  topUpCandidates,
  topUpSettlementSchema,
} from "../modules/bank/index.ts";

/**
 * Verrechnung zweier Eingangsbelege ohne Zahlung (#274): Gutschrift und Rechnung gleichen sich aus,
 * ohne dass ein Bankumsatz entsteht. Gibt die Verrechnung samt Gegenbelegen zurück.
 */
export const settleDocumentsFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(settlementSchema)
  .handler(async ({ data, context }) => settleDocuments(context.user.id, data));

export const reverseSettlementFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(reversalSchema)
  .handler(async ({ data, context }) => {
    await reverseSettlement(context.user.id, data.id, data.date, data.note);
    return { ok: true };
  });

/** Gleicht einen Beleg mit dem Guthaben einer Aufladung aus (#1908) */
export const settleWithTopUpFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(topUpSettlementSchema)
  .handler(async ({ data, context }) => settleWithTopUp(context.user.id, data));

/** Verrechnungen eines Belegs, dazu offene Belege desselben Lieferanten als Gegenbeleg und Aufladungen mit Rest */
export const getDocumentSettlements = createServerFn({ method: "GET" })
  .middleware([readMiddleware])
  .validator(z.uuid())
  .handler(async ({ data }) => ({
    settlements: await listSettlements(data),
    candidates: await settlementCandidates(data),
    topUps: await topUpCandidates(data),
    open: await openAmount(data),
  }));
