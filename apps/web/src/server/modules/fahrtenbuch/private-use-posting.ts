import { ACCOUNTS, isZmJahr, type PostingLine, periodLabel, ZM_JAHR } from "@haben/core";
import { and, eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { openBooks, post, postReversalOf, validTripLogPosting } from "../buchhaltung/index.ts";
import { loadCostCenterCodes } from "../kostenstellen/index.ts";
import { gbrPartnerForPosting } from "../stammdaten/index.ts";
import { TripLogError } from "./error.ts";
import { privateUsePlan, validPostings } from "./private-use.ts";
import { lockReference } from "./private-use-method.ts";
import { type PrivateUseInput, type PrivateUsePostingInput, privateUsePostingSchema, privateUseSchema } from "./private-use-schema.ts";
import { lockVehicle, type Vehicle } from "./vehicles.ts";

/*
 * Buchen und Stornieren des Privatanteils nach dem Fahrtenbuch (#1092): je Zeitraum eine Buchung zum letzten Tag und eine
 * versiegelte Zeile in trip_log_postings. Das Fahrzeug bleibt dabei gesperrt, zwei gleichzeitige Buchungen laufen nacheinander.
 */

const { tripLogPostings: postings, vehicles } = schema;

/** Rechnet eine Buchung, ohne sie anzulegen */
export async function previewPrivateUse(input: PrivateUseInput, today: string) {
  const values = privateUseSchema.parse(input);
  const [vehicle] = await db.select().from(vehicles).where(eq(vehicles.id, values.vehicleId));
  if (!vehicle) throw new TripLogError("Fahrzeug nicht gefunden.");
  return privateUsePlan(db, vehicle, values, today);
}
export type PrivateUsePlan = Awaited<ReturnType<typeof previewPrivateUse>>;

/** Erlöse und Umsatzsteuer mit den Kostenstellen der Anlage, damit der Privatanteil in den Auswertungen zu ihrem Betrieb zählt */
async function withCostCenters(tx: Tx, { assetId }: Vehicle, lines: readonly PostingLine[], privateAccount: string): Promise<PostingLine[]> {
  const [asset] = assetId ? await tx.select().from(schema.assets).where(eq(schema.assets.id, assetId)) : [];
  if (!asset) return [...lines];
  const centers = await loadCostCenterCodes(tx, asset, { allowArchived: true });
  return lines.map((line) => (line.account === privateAccount ? line : { ...line, ...centers }));
}

/** Hat sich seit der Rückfrage etwas geändert, etwa eine Fahrt in einem zweiten Tab, bucht Haben nichts */
function assertShown({ posting }: PrivateUsePlan, shown: PrivateUsePostingInput["shown"]): void {
  if (!shown || (posting.withdrawal === shown.withdrawal && posting.vatBase === shown.vatBase && posting.vat === shown.vat)) return;
  throw new TripLogError("Der Privatanteil hat sich seit dem Berechnen geändert, etwa durch eine Fahrt. Gebucht wurde nichts. Berechne ihn noch einmal.");
}

export async function bookPrivateUse(actor: string, input: PrivateUsePostingInput, today: string): Promise<{ id: string }> {
  const values = privateUsePostingSchema.parse(input);
  return withActor(actor, async (tx) => {
    const vehicle = await lockVehicle(tx, values.vehicleId);
    await lockReference(tx, vehicle);
    const books = await openBooks(tx);
    const plan = await privateUsePlan(tx, vehicle, values, today);
    assertShown(plan, values.shown);
    const gbrPartnerNumber = await gbrPartnerForPosting(tx, books.rechtsform === "gbr", values.gbrPartnerNumber);
    const entryId = await post(tx, books, {
      date: plan.date,
      description: `Privatanteil laut Fahrtenbuch ${periodLabel(values)} · ${vehicle.name}`,
      sourceType: "fahrtenbuch",
      sourceId: vehicle.id,
      gbrPartnerNumber,
      lines: await withCostCenters(tx, vehicle, plan.lines, ACCOUNTS[books.kontenrahmen].privatentnahmen),
    });
    const { vehicleId, year, month, costs, costShare, note } = values;
    const [row] = await tx
      .insert(postings)
      .values({
        vehicleId,
        year,
        month,
        businessKm: plan.km.business,
        totalKm: plan.km.total,
        ...costs,
        depreciation: plan.depreciation,
        acquisition: plan.acquisition,
        costShare,
        ...plan.posting,
        note,
        entryId,
      })
      .returning({ id: postings.id });
    return row!;
  });
}

/** Hebt eine Buchung am selben Tag auf; einen Zeitraum erst, wenn sein Jahr nicht mehr gebucht ist */
export async function reversePrivateUse(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const [found] = await tx.select({ vehicleId: postings.vehicleId, reversesId: postings.reversesId }).from(postings).where(eq(postings.id, id));
    if (!found || found.reversesId) throw new TripLogError("Buchung nicht gefunden.");
    await lockVehicle(tx, found.vehicleId);
    const [original] = await tx
      .select()
      .from(postings)
      .where(and(eq(postings.id, id), validTripLogPosting()));
    if (!original) throw new TripLogError("Die Buchung ist bereits storniert.");
    const booked = await validPostings(tx, original.vehicleId, original.year);
    if (!isZmJahr(original) && booked.some((b) => b.month === ZM_JAHR)) {
      throw new TripLogError(`Storniere zuerst das Jahr ${original.year}: Es ist mit diesem Zeitraum verrechnet.`);
    }
    const entryId = await postReversalOf(tx, await openBooks(tx), original.entryId);
    const { id: reversesId, createdAt: _createdAt, withdrawal, vatBase, vat, ...copied } = original;
    await tx.insert(postings).values({ ...copied, withdrawal: -withdrawal, vatBase: -vatBase, vat: -vat, reversesId, entryId });
  });
}
