import { and, asc, eq, isNull, notExists, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";

/*
 * Gebuchte Privatanteile nach dem Fahrtenbuch (#1092), soweit Anlagen und Leasingfahrzeuge davon abhängen. Gebucht wird im
 * Modul fahrtenbuch; es steht über diesem, deshalb liest die Sperre gegen die 1-%-Regel hier die Tabelle.
 */

const { tripLogPostings: postings, vehicles } = schema;
const reversal = alias(postings, "reversal");

/** Gültige Zeilen: weder ein Storno noch storniert */
export const validTripLogPosting = (): SQL | undefined =>
  and(isNull(postings.reversesId), notExists(db.select({ one: sql`1` }).from(reversal).where(eq(reversal.reversesId, postings.id))));

type Reference = { assetId: string } | { leasedVehicleId: string };

/** Jahre, für die zur Anlage oder zum Leasingfahrzeug ein Privatanteil nach dem Fahrtenbuch gebucht ist */
async function tripLogYears(q: Db | Tx, reference: Reference): Promise<number[]> {
  const linked = "assetId" in reference ? eq(vehicles.assetId, reference.assetId) : eq(vehicles.leasedVehicleId, reference.leasedVehicleId);
  const rows = await q
    .selectDistinct({ year: postings.year })
    .from(postings)
    .innerJoin(vehicles, eq(vehicles.id, postings.vehicleId))
    .where(and(linked, validTripLogPosting()))
    .orderBy(asc(postings.year));
  return rows.map((row) => row.year);
}

/** Sperrt, was sich mit dem gebuchten Privatanteil beißt (`before`: „bevor die 1-%-Regel gilt“); `conflicts` nennt die Jahre, die es betrifft */
export async function assertNoTripLogPosting(tx: Tx, reference: Reference, before: string, conflicts: (year: number) => boolean = () => true): Promise<void> {
  const year = (await tripLogYears(tx, reference)).find(conflicts);
  if (year === undefined) return;
  throw new UserError(`Für das Fahrzeug ist ${year} der Privatanteil nach dem Fahrtenbuch gebucht. Storniere ihn im Fahrtenbuch, bevor ${before}.`);
}
