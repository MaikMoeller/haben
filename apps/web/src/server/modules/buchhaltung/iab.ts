import { AssetError, depreciationSchedule, germanDay, iabAbgangZuFrueh, iabAbzug, iabAnlagenbasis, nutztHandelsplan, wirtschaftsjahrZu } from "@haben/core";
import { and, asc, eq, getTableColumns, gte, inArray, lte, sql, sum } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { loadCostCenterCodes } from "../kostenstellen/index.ts";
import { loadCompany, wirtschaftsjahrDerFirma } from "../stammdaten/index.ts";

export class IabError extends UserError {}

const abzug = schema.iabAbzuege;
const zuordnung = schema.iabZuordnungen;
const iabSperre = sql`select pg_advisory_xact_lock(hashtext('haben.iab'))`;
const betrag = z.number().int().min(1).max(20_000_000);
const abzugsjahr = z.number().int().min(2020).max(9999);
const basis = { jahr: abzugsjahr, betrag };

export const iabErfassungSchema = z.discriminatedUnion("art", [
  z.object({
    ...basis,
    art: z.literal("neu"),
    kosten: z.number().int().min(1).max(2_147_483_647),
    gewinn: z.number().int().safe().nullable(),
    bestandVollstaendig: z.boolean(),
  }),
  z.object({ ...basis, art: z.literal("altbestand") }),
]);

export const iabZuordnungSchema = z.object({
  iabId: z.uuid(),
  hinzurechnung: betrag,
  herabsetzung: z.number().int().min(0).max(20_000_000),
  nutzungBestaetigt: z.literal(true),
});

export async function iabBestand(q: Db | Tx = db, bisJahr?: number) {
  // Anlagen bis zum Ende des Wirtschaftsjahres `bisJahr` (#2880)
  const bis = bisJahr === undefined ? sql`` : sql`and a.acquisition_date <= ${wirtschaftsjahrDerFirma(await loadCompany(q), bisJahr).bis}::date`;
  return q
    .select({
      ...getTableColumns(abzug),
      offen:
        sql<number>`${abzug.betrag} - ${abzug.korrektur} - coalesce((select sum(z.hinzurechnung) from iab_zuordnungen z join assets a on a.id = z.asset_id where z.iab_id = iab_abzuege.id ${bis}), 0)`.mapWith(
          Number,
        ),
    })
    .from(abzug)
    .orderBy(asc(abzug.jahr), asc(abzug.createdAt));
}

function offenerIabBestand(bestand: Awaited<ReturnType<typeof iabBestand>>, jahr: number): number {
  return bestand.filter((row) => row.jahr >= jahr - 3 && row.jahr <= jahr && row.geprueft).reduce((sum, row) => sum + row.offen, 0);
}

async function iabOffenesJahr(tx: Tx, jahr: number): Promise<void> {
  // Dieselbe Sperre wie der Jahresabschluss, damit kein Abschluss dazwischenkommt.
  await tx.execute(sql`select haben_lock_audit_chain()`);
  const [abschluss] = await tx.select({ jahr: schema.yearClosings.year }).from(schema.yearClosings).where(eq(schema.yearClosings.year, jahr));
  if (abschluss) throw new IabError(`Das Jahr ${jahr} ist bereits abgeschlossen.`);
}

export async function iabErfassen(actor: string, input: z.input<typeof iabErfassungSchema>, entwurfId?: string) {
  const data = iabErfassungSchema.parse(input);
  return withActor(actor, async (tx) => {
    await tx.execute(iabSperre);
    const altbestand = data.art === "altbestand";
    if (!altbestand) await iabOffenesJahr(tx, data.jahr);
    const bestand = await iabBestand(tx, data.jahr);
    if (entwurfId && !bestand.some((row) => row.id === entwurfId && !row.geprueft && row.art === "neu" && row.jahr === data.jahr)) {
      throw new IabError("Der IAB-Entwurf wurde nicht gefunden oder bereits geprüft.");
    }
    const offen = offenerIabBestand(bestand, data.jahr);
    const grenze = altbestand ? null : iabAbzug(data.gewinn, data.bestandVollstaendig ? offen : null, data.kosten);
    if (!altbestand && (data.betrag > Math.floor(data.kosten / 2) || (grenze !== null && data.betrag > grenze))) {
      throw new IabError("Der Abzug überschreitet die Kosten-, Gewinn- oder Bestandsgrenze nach § 7g EStG.");
    }
    if (!altbestand && data.gewinn !== null && data.gewinn > 20_000_000) throw new IabError("Der Gewinn liegt über 200.000 €.");
    const values = {
      ...data,
      bestandVollstaendig: !altbestand && data.bestandVollstaendig,
      geprueft: altbestand || grenze !== null,
    };
    const [row] = entwurfId ? await tx.update(abzug).set(values).where(eq(abzug.id, entwurfId)).returning() : await tx.insert(abzug).values(values).returning();
    if (values.geprueft) {
      // Ein rückdatierter Abzug darf auch die Grenze schon geprüfter Folgejahre nicht verletzen.
      const folgejahre = new Set(
        bestand
          .filter((eintrag) => eintrag.geprueft && eintrag.art === "neu" && eintrag.jahr > data.jahr && eintrag.jahr <= data.jahr + 3)
          .map(({ jahr }) => jahr),
      );
      for (const jahr of folgejahre) {
        if (offenerIabBestand(await iabBestand(tx, jahr), jahr) > 20_000_000) {
          throw new IabError(`Der Abzug überschreitet die IAB-Bestandsgrenze für ${jahr} nach § 7g EStG.`);
        }
      }
    }
    return row!;
  });
}

async function iabAnlage(tx: Tx, assetId: string, kapitalgesellschaft: boolean) {
  const [asset] = await tx.select().from(schema.assets).where(eq(schema.assets.id, assetId)).for("update");
  if (!asset) throw new IabError("Die Anlage wurde nicht gefunden.");
  const [gebucht] = await tx
    .select({ id: schema.assetDepreciations.id })
    .from(schema.assetDepreciations)
    .where(eq(schema.assetDepreciations.assetId, assetId))
    .limit(1);
  if (asset.openingDate || (!kapitalgesellschaft && gebucht)) throw new IabError("Für diese Anlage liegen bereits AfA-Buchungen oder ein Eröffnungswert vor.");
  return asset;
}

export async function iabZuordnen(actor: string, assetId: string, input: z.input<typeof iabZuordnungSchema>) {
  const data = iabZuordnungSchema.parse(input);
  return withActor(actor, async (tx) => {
    await tx.execute(iabSperre);
    const company = await loadCompany(tx);
    const beginnMonat = company.wirtschaftsjahrBeginn;
    const kapitalgesellschaft = nutztHandelsplan(company.rechtsform);
    const asset = await iabAnlage(tx, assetId, kapitalgesellschaft);
    // Investitionsjahr ist das Wirtschaftsjahr der Anschaffung (§ 7g Abs. 2 EStG, #2880)
    const investitionsjahr = wirtschaftsjahrZu(asset.acquisitionDate, { beginnMonat }).jahr;
    await iabOffenesJahr(tx, investitionsjahr);
    if (iabAbgangZuFrueh(asset.acquisitionDate, asset.disposalDate, beginnMonat)) {
      throw new IabError("Die Anlage ist vor Ablauf der IAB-Nutzungsfrist abgegangen.");
    }
    const bestand = await iabBestand(tx);
    const quelle = bestand.find((row) => row.id === data.iabId);
    if (!quelle?.geprueft) throw new IabError("Der IAB fehlt oder die Voraussetzungen sind noch nicht geprüft.");
    const bisher = await tx
      .select({ iabId: zuordnung.iabId, abzugsjahr: abzug.jahr, hinzurechnung: zuordnung.hinzurechnung, herabsetzung: zuordnung.herabsetzung })
      .from(zuordnung)
      .innerJoin(abzug, eq(abzug.id, zuordnung.iabId))
      .where(eq(zuordnung.assetId, assetId));
    try {
      const steuerbasis = iabAnlagenbasis(investitionsjahr, asset.cost, [
        ...bisher.map((row) => ({ ...row, verfuegbar: row.hinzurechnung })),
        { ...data, abzugsjahr: quelle.jahr, verfuegbar: quelle.offen },
      ]);
      depreciationSchedule({ ...asset, beginnMonat, cost: steuerbasis });
    } catch (error) {
      if (error instanceof AssetError || error instanceof RangeError) throw new IabError(error.message);
      throw error;
    }
    const [row] = await tx
      .insert(zuordnung)
      .values({ ...data, assetId })
      .returning();
    return row!;
  });
}

/** Summen je Anlage; ein Eintrag mit 0 steht für eine Zuordnung ohne Kostenminderung. */
export async function iabHerabsetzungen(ids: string[], q: Db | Tx = db): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await q
    .select({ id: zuordnung.assetId, betrag: sum(zuordnung.herabsetzung).mapWith(Number) })
    .from(zuordnung)
    .where(inArray(zuordnung.assetId, ids))
    .groupBy(zuordnung.assetId);
  return new Map(rows.map(({ id, betrag }) => [id, betrag]));
}

/** Hebt die Zuordnung auf. Bereits gebuchte AfA wird mit einer Differenzbuchung berichtigt. */
export async function iabZuordnungZuruecknehmen(actor: string, assetId: string, iabId: string): Promise<void> {
  return withActor(actor, async (tx) => {
    await tx.execute(iabSperre);
    const [asset] = await tx.select().from(schema.assets).where(eq(schema.assets.id, assetId)).for("update");
    if (!asset) throw new IabError("Die Anlage wurde nicht gefunden.");
    const vorher = (await iabHerabsetzungen([assetId], tx)).get(assetId) ?? 0;
    // Das Löschen schreibt ins Audit-Log. Die Kostenstelle für die Korrekturbuchung vorher sperren.
    const kostenstellen = await loadCostCenterCodes(tx, asset, { allowArchived: true });
    const [row] = await tx
      .delete(zuordnung)
      .where(and(eq(zuordnung.assetId, assetId), eq(zuordnung.iabId, iabId)))
      .returning({ herabsetzung: zuordnung.herabsetzung });
    if (!row) throw new IabError("Die IAB-Zuordnung wurde nicht gefunden.");
    if (row.herabsetzung && !nutztHandelsplan((await loadCompany(tx)).rechtsform)) {
      const { bookIabKorrektur } = await import("./assets-buchen.ts");
      await bookIabKorrektur(tx, asset, vorher, vorher - row.herabsetzung, kostenstellen);
    }
  });
}

/** IAB-Beträge der Anlage EÜR; übernommene Beträge sind bereits im Abzugsjahr erklärt. */
export async function iabEuerWerte(jahr: number, q: Db | Tx = db) {
  const company = await loadCompany(q);
  const wj = wirtschaftsjahrDerFirma(company, jahr);
  const [abzuege, zuordnungen] = await Promise.all([
    q
      .select({ betrag: abzug.betrag, geprueft: abzug.geprueft, korrektur: abzug.korrektur })
      .from(abzug)
      .where(and(eq(abzug.jahr, jahr), eq(abzug.art, "neu"))),
    q
      .select({ abzugsjahr: abzug.jahr, hinzurechnung: zuordnung.hinzurechnung, herabsetzung: zuordnung.herabsetzung })
      .from(zuordnung)
      .innerJoin(abzug, eq(zuordnung.iabId, abzug.id))
      .innerJoin(schema.assets, eq(zuordnung.assetId, schema.assets.id))
      .where(and(gte(schema.assets.acquisitionDate, wj.von), lte(schema.assets.acquisitionDate, wj.bis))),
  ]);
  const hinzurechnung = (abzugsjahr: number) => zuordnungen.filter((row) => row.abzugsjahr === abzugsjahr).reduce((sum, row) => sum + row.hinzurechnung, 0);
  const werte = {
    iabAbzug: abzuege.reduce((sum, row) => sum + (row.geprueft ? row.betrag - row.korrektur : 0), 0),
    iabHinzurechnungVorjahr: hinzurechnung(jahr - 1),
    iabHinzurechnungVorZweiJahren: hinzurechnung(jahr - 2),
    iabHinzurechnungVorDreiJahren: hinzurechnung(jahr - 3),
    iabHerabsetzung: zuordnungen.reduce((sum, row) => sum + row.herabsetzung, 0),
  };
  const offeneIabReste =
    jahr + 3 < wirtschaftsjahrZu(germanDay(), { beginnMonat: company.wirtschaftsjahrBeginn }).jahr
      ? (await iabBestand(q)).filter((row) => row.jahr === jahr && row.geprueft && row.offen > 0).length
      : 0;
  return {
    offeneIabReste,
    figures: Object.fromEntries(Object.entries(werte).filter(([, betrag]) => betrag !== 0)) as Partial<typeof werte>,
    offeneIabPruefungen: abzuege.filter((row) => !row.geprueft).length,
  };
}

/** Bucht den offenen IAB-Rest nach § 7g Abs. 3 im ursprünglichen Abzugsjahr aus. Auch vor Fristende möglich. */
export async function iabRestZuruecknehmen(actor: string, iabId: string): Promise<number> {
  return withActor(actor, async (tx) => {
    await tx.execute(iabSperre);
    const row = (await iabBestand(tx)).find((entry) => entry.id === iabId);
    if (!row?.geprueft || row.offen <= 0) throw new IabError("Für diesen IAB ist kein geprüfter Rest offen.");
    await tx
      .update(abzug)
      .set({ korrektur: row.korrektur + row.offen })
      .where(eq(abzug.id, iabId));
    return row.offen;
  });
}

/** Bestehende Zuordnungen für das Anlagenverzeichnis. */
export async function iabZuordnungen() {
  return db
    .select({
      assetId: zuordnung.assetId,
      iabId: zuordnung.iabId,
      hinzurechnung: zuordnung.hinzurechnung,
      herabsetzung: zuordnung.herabsetzung,
      name: schema.assets.name,
    })
    .from(zuordnung)
    .innerJoin(schema.assets, eq(schema.assets.id, zuordnung.assetId));
}
