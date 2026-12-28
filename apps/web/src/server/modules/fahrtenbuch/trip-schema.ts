import { kalenderjahr, VEHICLE_ASSIGNMENTS } from "@haben/core";
import { z } from "zod";
import { ERSTES_JAHR } from "../../../lib/jahre.ts";
import { MAX_KM, MAX_TEXT } from "../../../lib/fahrtenbuch.ts";

/* Eingaben des Fahrtenbuchs (#1092). Je Art stehen nur die Angaben im Schema, die Haben zu ihr speichert. */

const day = z.iso.date().refine((d) => kalenderjahr(d) >= ERSTES_JAHR, `Jahr vor ${ERSTES_JAHR}`);
const km = z.number().int("Nur ganze Kilometer.").min(0).max(MAX_KM);
const text = z.string().trim().max(MAX_TEXT, `Höchstens ${MAX_TEXT} Zeichen.`);
const trip = { vehicleId: z.uuid(), startDate: day, endDate: day, startKm: km, endKm: km };

/**
 * Pflicht sind bei der betrieblichen Fahrt Ziel und Zweck; Geschäftspartner und Umweg gibt es nicht bei jeder (BMF vom
 * 18.11.2009, Rn. 24). Für den Weg zur Betriebsstätte genügt ein kurzer Vermerk, für die Privatfahrt die Kilometer (Rn. 29).
 */
export const tripInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("betrieblich"),
    ...trip,
    destination: text.min(1, "Trag das Ziel ein."),
    detour: text,
    purpose: text.min(1, "Trag den Zweck ein."),
    partner: text,
  }),
  z.object({ kind: z.literal("betriebsstaette"), ...trip, destination: text }),
  z.object({ kind: z.literal("privat"), ...trip }),
  z.object({ kind: z.literal("stand"), vehicleId: z.uuid(), date: day, km }),
]);
export type TripInput = z.infer<typeof tripInputSchema>;

export const vehicleInputSchema = z
  .object({
    name: z.string().trim().min(1, "Trag eine Bezeichnung ein.").max(100),
    licensePlate: z.string().trim().min(1, "Trag das Kennzeichen ein.").max(20),
    assignment: z.enum(VEHICLE_ASSIGNMENTS),
    assetId: z.uuid().nullable(),
    leasedVehicleId: z.uuid().nullable(),
  })
  .refine((v) => (!v.assetId && !v.leasedVehicleId) || v.assignment === "betrieblich", "Anlage oder Leasing gibt es nur beim betrieblichen Fahrzeug.")
  .refine((v) => !v.assetId || !v.leasedVehicleId, "Entweder eine Anlage oder ein Leasingfahrzeug.");
export type VehicleInput = z.infer<typeof vehicleInputSchema>;
