/*
 * Fahrtenbuch (#1092): Fahrzeuge, Fahrten und Kilometerstände, Auswertung und Export; Privatanteil betrieblicher Fahrzeuge buchen.
 *
 * Öffentliche Schnittstelle des Moduls: Andere Module, Server Functions und Routen importieren nur von hier
 * (Modulgrenzen, scripts/modulgrenzen/regel.ts).
 */
export { type TripInput, tripInputSchema, type VehicleInput, vehicleInputSchema } from "./trip-schema.ts";
export { archiveVehicle, createVehicle, listVehicles, lockVehicles, updateVehicle, type VehicleListEntry, vehicleReferences } from "./vehicles.ts";
export { createTrip, reverseTrip, tripLog } from "./trips.ts";
export { insertImportedTrips, planTripImport, type TripImportPlan } from "./trip-import.ts";
export { tripLogFile, type TripLogFile, tripLogsOfYear } from "./export.ts";
export { type PrivateUseInput, type PrivateUsePostingInput, privateUsePostingSchema, privateUseSchema } from "./private-use-schema.ts";
export { bookPrivateUse, type PrivateUsePlan, previewPrivateUse, reversePrivateUse } from "./private-use-posting.ts";
export { listPrivateUse, tripLogPostingsOfYear, tripLogPrivateUseByMonth } from "./private-use-lists.ts";
export { type PrivateUseListEntry, type PrivateUseOverview, privateUseOverview } from "./private-use-overview.ts";
