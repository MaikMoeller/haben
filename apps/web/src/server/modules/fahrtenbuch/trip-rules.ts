import { formatKm, TRIP_KIND_LABEL, type TripConflict, type TripKind, type TripSpan } from "@haben/core";
import { formatDate } from "../../../lib/format.ts";
import type { schema } from "../../db/index.ts";
import type { TripInput } from "./trip-schema.ts";

/* Regeln für eine neue Zeile im Fahrtenbuch (#1092), für das Eintragen von Hand und den CSV-Import (#4635) gleich */

export type TripValues = Omit<typeof schema.trips.$inferInsert, "id" | "createdAt" | "reversesId">;

/** Der Kilometerstand hat Tag und Stand nur einmal, die Tabelle führt ihn als Zeile ohne Strecke */
export const toValues = (input: TripInput): TripValues =>
  input.kind === "stand"
    ? { kind: "stand", vehicleId: input.vehicleId, startDate: input.date, endDate: input.date, startKm: input.km, endKm: input.km }
    : input;

/** Was an Tagen und Kilometern für sich genommen nicht stimmt; null, wenn alles passt */
export function spanProblem({ kind, startDate, endDate, startKm, endKm }: TripValues, today: string): string | null {
  if (endDate > today) return "Der Eintrag liegt in der Zukunft.";
  if (endDate < startDate) return "Die Fahrt endet vor ihrem Beginn.";
  return kind !== "stand" && endKm <= startKm ? "Der Kilometerstand am Ende muss höher sein als zu Beginn." : null;
}

const days = ({ startDate, endDate }: TripSpan) =>
  startDate === endDate ? `vom ${formatDate(startDate)}` : `vom ${formatDate(startDate)} bis ${formatDate(endDate)}`;

const kilometres = ({ startKm, endKm }: TripSpan) => (startKm === endKm ? formatKm(startKm) : `${formatKm(startKm)} bis ${formatKm(endKm)}`);

/** „Privatfahrt“ vom 05.01.2027 (48.200 km bis 48.254 km) */
export const entryText = (entry: TripSpan & { kind: TripKind }): string => `„${TRIP_KIND_LABEL[entry.kind]}“ ${days(entry)} (${kilometres(entry)})`;

/** `other` nennt den Eintrag, zu dem die Fahrt nicht passt, `advice` den Ausweg bei doppelten Kilometern */
export const conflictText = (reason: TripConflict<TripSpan>["reason"], other: string, advice: string): string =>
  reason === "km"
    ? `Die Kilometer überschneiden sich mit ${other}. ${advice}`
    : `Tag und Kilometerstand passen nicht zu ${other}: Ein höherer Stand kann nicht an einem früheren Tag liegen.`;

export const storedConflictText = ({ reason, entry }: TripConflict<TripSpan & { kind: TripKind }>): string =>
  conflictText(reason, entryText(entry), "Prüf den Kilometerstand oder storniere den anderen Eintrag.");
