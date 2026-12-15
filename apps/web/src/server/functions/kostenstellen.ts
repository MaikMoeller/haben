import { SPHAEREN_AUSWAHL } from "@haben/core";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware, readMiddleware } from "../middleware.ts";
import { COST_CENTER_DIMENSIONS, createCostCenter, listCostCenters, renameCostCenter, setCostCenterArchived } from "../modules/kostenstellen/index.ts";

export const getCostCenters = createServerFn({ method: "GET" })
  .middleware([readMiddleware])
  .handler(() => listCostCenters());

export const createCostCenterFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({ dimension: z.enum(COST_CENTER_DIMENSIONS), code: z.string(), name: z.string(), sphaere: z.enum(SPHAEREN_AUSWAHL).nullable().default(null) }),
  )
  .handler(async ({ data, context }) => ({ id: await createCostCenter(context.user.id, data) }));

export const renameCostCenterFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), name: z.string() }))
  .handler(async ({ data, context }) => {
    await renameCostCenter(context.user.id, data.id, data.name);
    return { ok: true };
  });

export const archiveCostCenterFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), archived: z.boolean() }))
  .handler(async ({ data, context }) => {
    await setCostCenterArchived(context.user.id, data.id, data.archived);
    return { ok: true };
  });
