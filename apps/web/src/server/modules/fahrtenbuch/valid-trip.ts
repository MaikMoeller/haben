import { and, eq, isNull, notExists, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema } from "../../db/index.ts";

const reversal = alias(schema.trips, "reversal");

/** Gültige Zeilen des Fahrtenbuchs: weder ein Storno noch storniert */
export const validTrip = (): SQL | undefined =>
  and(isNull(schema.trips.reversesId), notExists(db.select({ one: sql`1` }).from(reversal).where(eq(reversal.reversesId, schema.trips.id))));
