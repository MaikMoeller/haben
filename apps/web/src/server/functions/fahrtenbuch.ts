import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "../middleware.ts";
import {
  archiveVehicle,
  bookPrivateUse,
  createTrip,
  createVehicle,
  listVehicles,
  previewPrivateUse,
  privateUseOverview,
  privateUsePostingSchema,
  privateUseSchema,
  reversePrivateUse,
  reverseTrip,
  tripInputSchema,
  tripLog,
  updateVehicle,
  vehicleInputSchema,
  vehicleReferences,
} from "../modules/fahrtenbuch/index.ts";
import { listContacts } from "../modules/stammdaten/index.ts";
import { today } from "../today.ts";
import { yearSchema, zeitraumSchema } from "./schemas.ts";

/** Fahrzeuge und das Fahrtenbuch des gewählten, mit dem Privatanteil des Jahres; ohne oder mit unbekannter Wahl das des ersten (#1092) */
export const getFahrtenbuch = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ vehicleId: z.uuid().optional(), year: yearSchema, zeitraum: zeitraumSchema }))
  .handler(async ({ data: { vehicleId, year, zeitraum } }) => {
    const [vehicles, references, contacts] = await Promise.all([listVehicles(), vehicleReferences(), listContacts()]);
    const vehicle = vehicles.find((v) => v.id === vehicleId) ?? vehicles[0] ?? null;
    return {
      vehicles,
      vehicle,
      log: vehicle && (await tripLog(vehicle.id, zeitraum)),
      privateUse: vehicle && (await privateUseOverview(vehicle, year, today())),
      zeitraum,
      references,
      contacts: contacts.map(({ id, name, ort }) => ({ id, name, ort })),
      today: today(),
    };
  });

export const createTripFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(tripInputSchema)
  .handler(({ data, context }) => createTrip(context.user.id, data, today()));

export const reverseTripFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(async ({ data, context }) => {
    await reverseTrip(context.user.id, data);
    return { ok: true };
  });

/** Legt ein Fahrzeug an oder ändert das mit `id` */
export const saveVehicleFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid().nullable(), vehicle: vehicleInputSchema }))
  .handler(async ({ data: { id, vehicle }, context }) => {
    if (!id) return { id: (await createVehicle(context.user.id, vehicle)).id };
    await updateVehicle(context.user.id, id, vehicle);
    return { id };
  });

export const archiveVehicleFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), archived: z.boolean() }))
  .handler(async ({ data, context }) => {
    await archiveVehicle(context.user.id, data.id, data.archived);
    return { ok: true };
  });

/** Rechnet den Privatanteil für die Rückfrage vor dem Buchen, ohne etwas anzulegen */
export const previewPrivateUseFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(privateUseSchema)
  .handler(({ data }) => previewPrivateUse(data, today()));

export const bookPrivateUseFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(privateUsePostingSchema)
  .handler(({ data, context }) => bookPrivateUse(context.user.id, data, today()));

export const reversePrivateUseFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(async ({ data, context }) => {
    await reversePrivateUse(context.user.id, data);
    return { ok: true };
  });
