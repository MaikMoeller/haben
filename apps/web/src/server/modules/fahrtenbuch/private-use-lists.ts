import { germanDay, monthsOfPeriod } from "@haben/core";
import { and, asc, desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { validTripLogPosting } from "../buchhaltung/index.ts";

/* Gebuchte Privatanteile nach dem Fahrtenbuch (#1092): für die Seite, die Umsatzsteuer und das Jahresarchiv */

const { gbrPartners, journalEntries, tripLogPostings: postings, vehicles } = schema;

/** Buchungen eines Fahrzeugs in einem Jahr, die letzte zuerst, auch stornierte, mit dem Tag von Buchung und Storno; in der GbR mit dem Gesellschafter */
export async function listPrivateUse(vehicleId: string, year: number, q: Db | Tx = db) {
  const reversal = alias(postings, "storno");
  const rows = await q
    .select({ posting: postings, date: journalEntries.date, reversedAt: reversal.createdAt, partner: gbrPartners.name, partnerNumber: gbrPartners.id })
    .from(postings)
    .innerJoin(journalEntries, eq(journalEntries.id, postings.entryId))
    .leftJoin(gbrPartners, eq(gbrPartners.id, journalEntries.gbrPartnerNumber))
    .leftJoin(reversal, eq(reversal.reversesId, postings.id))
    .where(and(eq(postings.vehicleId, vehicleId), eq(postings.year, year)))
    .orderBy(desc(postings.createdAt));
  return rows.flatMap(({ posting, reversedAt, ...rest }) =>
    posting.reversesId ? [] : [{ ...posting, ...rest, reversedOn: reversedAt && germanDay(reversedAt) }],
  );
}

/** Gebuchte Privatanteile eines Jahres für die Umsatzsteuer, je im letzten Monat ihres Zeitraums, ohne stornierte */
export async function tripLogPrivateUseByMonth(year: number, q: Db | Tx = db) {
  const rows = await q
    .select({ vehicleId: postings.vehicleId, name: vehicles.name, year: postings.year, month: postings.month, base: postings.vatBase, tax: postings.vat })
    .from(postings)
    .innerJoin(vehicles, eq(vehicles.id, postings.vehicleId))
    .where(and(eq(postings.year, year), validTripLogPosting()))
    .orderBy(vehicles.name, postings.month);
  return (month: number) =>
    rows.flatMap(({ vehicleId, name, base, tax, ...period }) =>
      (base !== 0 || tax !== 0) && monthsOfPeriod(period).at(-1)!.month === month ? [{ tripVehicleId: vehicleId, name, base, tax }] : [],
    );
}

/** Alle Zeilen eines Jahres für das Jahresarchiv, auch Stornos (mit umgekehrtem Vorzeichen): Ihre Summe ist, was gebucht ist */
export const tripLogPostingsOfYear = (year: number) =>
  db
    .select({ posting: postings, name: vehicles.name, licensePlate: vehicles.licensePlate, date: journalEntries.date })
    .from(postings)
    .innerJoin(vehicles, eq(vehicles.id, postings.vehicleId))
    .innerJoin(journalEntries, eq(journalEntries.id, postings.entryId))
    .where(eq(postings.year, year))
    .orderBy(asc(vehicles.name), asc(postings.createdAt), asc(postings.id));
