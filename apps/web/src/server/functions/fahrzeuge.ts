import { notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  createLeasedVehicle,
  deleteLeasedVehicle,
  getLeasedVehicle,
  leasedVehicleDefaults,
  leasedVehicleInputSchema,
  updateLeasedVehicle,
} from "../modules/buchhaltung/index.ts";
import { authMiddleware } from "../middleware.ts";
import { detailId } from "./schemas.ts";

/* Gemietete und geleaste Fahrzeuge mit Privatnutzung (#3085), Seiten unter /anlagen/fahrzeuge */

export const getLeasedVehicleDetail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(detailId)
  .handler(async ({ data }) => {
    const result = await getLeasedVehicle(data);
    if (!result) throw notFound();
    return result;
  });

export const getLeasedVehicleDefaults = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => leasedVehicleDefaults());

export const createLeasedVehicleFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(leasedVehicleInputSchema)
  .handler(async ({ data, context }) => {
    const vehicle = await createLeasedVehicle(context.user.id, data);
    return { id: vehicle.id };
  });

export const updateLeasedVehicleFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), vehicle: leasedVehicleInputSchema }))
  .handler(async ({ data, context }) => {
    await updateLeasedVehicle(context.user.id, data.id, data.vehicle);
    return { ok: true };
  });

export const deleteLeasedVehicleFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(async ({ data, context }) => {
    await deleteLeasedVehicle(context.user.id, data);
    return { ok: true };
  });
