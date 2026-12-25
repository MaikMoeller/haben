import { DARLEHEN_LAUFZEITEN, DARLEHEN_ZWECKE, DARLEHENSGEBER } from "@haben/core";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "../middleware.ts";
import { createLoan, listLoans, loanCostCentersSchema, loanSchema, updateLoanCostCenters } from "../modules/bank/index.ts";
import { kostenstellenZurWahl } from "../modules/kostenstellen/index.ts";

export const getLoans = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => ({
    loans: await listLoans(),
    kostenstellen: await kostenstellenZurWahl(),
    lenders: Object.entries(DARLEHENSGEBER).map(([value, label]) => ({ value, label })),
    terms: Object.entries(DARLEHEN_LAUFZEITEN).map(([value, label]) => ({ value, label })),
    purposes: Object.entries(DARLEHEN_ZWECKE).map(([value, label]) => ({ value, label })),
  }));

export const createLoanFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(loanSchema)
  .handler(async ({ data, context }) => ({ id: await createLoan(context.user.id, data) }));

export const updateLoanCostCentersFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(loanCostCentersSchema)
  .handler(async ({ data, context }) => {
    await updateLoanCostCenters(context.user.id, data);
    return { ok: true };
  });
