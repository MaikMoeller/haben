import { DIREKT_AUSGABE_KATEGORIEN } from "@haben/core";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "../middleware.ts";
import { createSelfBilling, lastSupplierTaxData, selfBillingInputSchema, selfBillingSupplierProblems } from "../modules/belege/index.ts";
import { listContactChoices, listTextBlocks, listUnits, loadCompany } from "../modules/stammdaten/index.ts";
import { today } from "../today.ts";
import { categoryOptions } from "./category-options.ts";

/** Auswahl und Vorbelegung für das Formular „Neue Gutschrift“ (#1208) */
export const getNewSelfBilling = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const [suppliers, units, { kontenrahmen }, textBlocks, taxData, supplierProblems] = await Promise.all([
      listContactChoices("lieferant"),
      listUnits(),
      loadCompany(),
      listTextBlocks(),
      lastSupplierTaxData(),
      selfBillingSupplierProblems(),
    ]);
    return {
      today: today(),
      suppliers,
      units: units.filter((u) => !u.archivedAt).map((u) => u.label),
      categories: categoryOptions(kontenrahmen, DIREKT_AUSGABE_KATEGORIEN),
      textBlocks,
      taxData,
      supplierProblems,
    };
  });

export const finalizeSelfBilling = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ requestId: z.uuid(), input: selfBillingInputSchema }))
  .handler(({ data, context }) => createSelfBilling(context.user.id, data.requestId, data.input, today()));
