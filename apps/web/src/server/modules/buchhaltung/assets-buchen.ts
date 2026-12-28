import {
  ACCOUNTS,
  ASSET_ACCOUNTS,
  depreciationAccount,
  entnahmePosting,
  nutztHandelsplan,
  privateUsePosting,
  restbuchwertKonto,
  type PostingLine,
  type ScheduleYear,
  afaBuchungstag,
  kalenderjahr,
  MONTHS,
  wirtschaftsjahr,
  wirtschaftsjahrNummer,
} from "@haben/core";
import { asc, eq, inArray } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import { loadCostCenterCodes, type CostCenterCodes } from "../kostenstellen/index.ts";
import { withAdditions } from "./asset-nachtrag.ts";
import { afaPlanFehlerListe } from "./asset-plan.ts";
import { afaSperren } from "./asset-sperre.ts";
import { kleinunternehmerByYear, kleinunternehmerInYear } from "./asset-kleinunternehmer.ts";
import { afaBuchbarAb, type Asset, AssetUserError, canBookYear, yearPlan } from "./assets.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { afaPlanFehlerText } from "../../../lib/offene-afa.ts";
import { stapelOpeningCovering } from "./eroeffnung.ts";
import { iabHerabsetzungen } from "./iab.ts";
import { bookVehicleYear, vehiclesTodo } from "./leased-vehicles-buchen.ts";
import { openBooks, post } from "./ledger.ts";

/*
 * Buchen der Abschreibungen eines Jahres (assets.ts hält Anlagen und Plan): AfA, Abgang, Eröffnung übernommener
 * Anlagen, Privatnutzung und Entnahme, festgeschrieben; im selben Lauf die Privatnutzung gemieteter und geleaster
 * Fahrzeuge (leased-vehicles-buchen.ts).
 */

type Books = Awaited<ReturnType<typeof openBooks>>;
type YearPlan = ReturnType<typeof yearPlan>;

/**
 * Was im Jahr zu buchen ist, Anlagen mit nicht berechenbarem Plan, und Anlagen mit ungebuchten früheren Jahren (für die
 * Meldung), soweit sie aufhalten (afaSperren). Auch frühere Jahre mit ihrem Kleinunternehmer-Status: Beim Fahrrad hängt
 * allein an der Umsatzsteuer, ob dort etwas zu buchen war (#530).
 */
async function todoOfYear(
  tx: Tx,
  books: Books,
  assets: Asset[],
  done: Set<string>,
  year: number,
  kleinunternehmer: Awaited<ReturnType<typeof kleinunternehmerByYear>>,
  tax: boolean,
  minderungen: Map<string, number>,
) {
  const beginnMonat = books.wirtschaftsjahrBeginn;
  const missing: string[] = [];
  const mitFehler: { name: string; afaPlanFehler: string | null }[] = [];
  const sperren = afaSperren(tx, books);
  const todo: { asset: Asset; plan: YearPlan }[] = [];
  for (const asset of assets) {
    const minderung = minderungen.get(asset.id) ?? 0;
    const start = wirtschaftsjahrNummer(asset.openingDate ?? asset.acquisitionDate, beginnMonat);
    const earlier: number[] = [];
    for (let y = start; y < year; y++) {
      const offen = yearPlan(asset, y, beginnMonat, kleinunternehmer(y), tax, minderung).hasWork && !done.has(`${asset.id}|${y}`);
      if (offen && (await sperren.haeltAuf(asset, y))) earlier.push(y);
    }
    if (earlier.length > 0) missing.push(`${asset.name} (${earlier.join(", ")})`);
    const plan = yearPlan(asset, year, beginnMonat, kleinunternehmer(year), tax, minderung);
    if (done.has(`${asset.id}|${year}`)) continue;
    if (plan.afaPlanFehler) mitFehler.push({ name: asset.name, afaPlanFehler: plan.afaPlanFehler });
    if (plan.hasWork) todo.push({ asset, plan });
  }
  return { missing, mitFehler, todo };
}

/**
 * Eröffnungsbuchung einer übernommenen Anlage bei ihrer ersten AfA (Anlagekonto an Saldenvortrag). Mit Restbuchwert 0 €
 * (voll abgeschrieben, weiter privat genutzt) gibt es nichts zu eröffnen: Eine Buchung ohne Zeilen lehnt die
 * Festschreibung ab. Als gebucht gilt die Anlage dann über ihre erste AfA-Zeile.
 */
async function bookOpening(tx: Tx, books: Books, asset: Asset): Promise<void> {
  if (!asset.openingDate || asset.openingEntryId || !asset.openingBookValue) return;
  const kr = books.kontenrahmen;
  // Steht die Anlage schon in der Eröffnung aus dem DATEV-Stapel, verweist sie darauf statt noch einmal zu buchen
  const covering = await stapelOpeningCovering(tx, asset.acquisitionDate);
  const openingEntryId =
    covering?.id ??
    (await post(tx, books, {
      date: asset.openingDate,
      description: `Eröffnung Anlage · ${asset.name}`,
      sourceType: "asset",
      sourceId: asset.id,
      lines: [
        { account: asset.account, debit: asset.openingBookValue!, credit: 0, taxCode: null },
        { account: ACCOUNTS[kr].saldenvortrag, debit: 0, credit: asset.openingBookValue!, taxCode: null },
      ],
    }));
  await tx.update(schema.assets).set({ openingEntryId }).where(eq(schema.assets.id, asset.id));
}

function abschreibungsZeilen(books: Books, asset: Asset, row: ScheduleYear, year: number, minderung: number, kostenstellen: CostCenterCodes): PostingLine[] {
  const special = row.specialDepreciation ?? 0;
  const kr = books.kontenrahmen;
  const disposalInYear = asset.disposalDate && wirtschaftsjahrNummer(asset.disposalDate, books.wirtschaftsjahrBeginn) === year;
  const lines: PostingLine[] = [];
  const abschreiben = (account: string, betrag: number) => {
    lines.push({ account, debit: betrag, credit: 0, taxCode: null, ...kostenstellen });
    lines.push({ account: asset.account, debit: 0, credit: betrag, taxCode: null });
  };
  if (minderung > 0) {
    const konto = ASSET_ACCOUNTS[kr][asset.kind === "kfz" ? "iabHerabsetzungKfz" : "iabHerabsetzung"];
    abschreiben(konto, minderung);
  }
  if (row.depreciation !== 0) {
    abschreiben(depreciationAccount(asset.kind, asset.method, kr), row.depreciation);
  }
  if (special > 0) {
    // DATEV-Dokument 1000182: eigene Konten für § 7g Abs. 5, getrennt nach Kfz.
    const konto = ASSET_ACCOUNTS[kr][asset.kind === "kfz" ? "sonderAfaKfz" : "sonderAfa"];
    abschreiben(konto, special);
  }
  if (row.disposal !== 0) {
    // Bei einer Entnahme Restbuchwert bei Buchgewinn bzw. -verlust (DATEV 2315/2310, SKR04 4855/6895), sonst wie bisher
    const konto = restbuchwertKonto(kr, disposalInYear ? asset.disposalWithdrawal : null, row.disposal);
    abschreiben(konto, row.disposal);
  }
  return lines;
}

/** AfA und Abgang eines Jahres als eine Buchung; null, wenn beides 0 ist */
async function bookDepreciationRow(tx: Tx, books: Books, asset: Asset, row: ScheduleYear, year: number, minderung: number): Promise<string | null> {
  const special = row.specialDepreciation ?? 0;
  if (row.depreciation === 0 && row.disposal === 0 && special === 0 && minderung === 0) return null;
  const wj = wirtschaftsjahr(year, { beginnMonat: books.wirtschaftsjahrBeginn })!;
  const disposalInYear = asset.disposalDate && asset.disposalDate >= wj.von && asset.disposalDate <= wj.bis;
  const kostenstellen = await loadCostCenterCodes(tx, asset, { allowArchived: true });
  const lines = abschreibungsZeilen(books, asset, row, year, minderung, kostenstellen);
  return post(tx, books, {
    date: disposalInYear ? asset.disposalDate! : wj.bis,
    description: `AfA ${year} · ${asset.name}${row.disposal ? " (Abgang)" : ""}`,
    sourceType: "asset",
    sourceId: asset.id,
    lines,
  });
}

/**
 * Privatnutzung: je Monat eine Entnahme zum Monatsende; die Id der ersten Buchung oder null. Ein Fahrrad hat als
 * Kleinunternehmer weder Entnahme noch Umsatzsteuer, dann gibt es im Monat nichts zu buchen (#530).
 */
async function bookPrivateUse(tx: Tx, books: Books, asset: Asset, privateUse: NonNullable<YearPlan["privateUse"]>, year: number) {
  let first: string | null = null;
  for (const [index, month] of privateUse.months.entries()) {
    const lines = privateUsePosting(privateUse.byMonth[index]!, books.kontenrahmen);
    if (lines.length === 0) continue;
    const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    const useId = await post(tx, books, {
      date: end,
      description: `Privatnutzung ${String(month).padStart(2, "0")}/${year} · ${asset.name}`,
      sourceType: "asset",
      sourceId: asset.id,
      lines,
    });
    first ??= useId;
  }
  return first;
}

/** Entnahme der Anlage zum Abgangsdatum (#1970): Privatentnahme an Erlöskonto und Umsatzsteuer; null ohne Entnahmewert */
async function bookWithdrawal(tx: Tx, books: Books, asset: Asset, withdrawal: NonNullable<YearPlan["withdrawal"]>, restbuchwert: number) {
  const lines = entnahmePosting(withdrawal.umsatz, withdrawal.value, restbuchwert, books.kontenrahmen);
  if (lines.length === 0) return null;
  return post(tx, books, { date: withdrawal.date, description: `Entnahme · ${asset.name}`, sourceType: "asset", sourceId: asset.id, lines });
}

/** Eine Anlage im Jahr: Eröffnung, AfA und Abgang, Privatnutzung, Entnahme, dann die Zeile in asset_depreciations */
async function bookAssetYear(tx: Tx, books: Books, asset: Asset, plan: YearPlan, year: number): Promise<void> {
  const row: ScheduleYear = plan.row ?? { year, opening: 0, addition: 0, depreciation: 0, disposal: 0, closing: 0 };
  await bookOpening(tx, books, asset);
  let entryId = await bookDepreciationRow(tx, books, asset, row, year, plan.minderung);
  if (plan.privateUse) {
    const useId = await bookPrivateUse(tx, books, asset, plan.privateUse, year);
    entryId ??= useId;
  }
  if (plan.withdrawal) {
    const withdrawalId = await bookWithdrawal(tx, books, asset, plan.withdrawal, row.disposal);
    entryId ??= withdrawalId;
  }
  await tx.insert(schema.assetDepreciations).values({
    assetId: asset.id,
    year,
    depreciation: row.depreciation,
    disposal: row.disposal,
    privateUse: plan.privateUse?.withdrawal ?? 0,
    privateUseVat: plan.privateUse?.vat ?? 0,
    entryId: entryId!,
  });
}

/**
 * Bucht die Abschreibungen eines Jahres für alle Anlagen, festgeschrieben: AfA an Anlagekonto,
 * beim Abgang zusätzlich Restbuchwert an Anlagekonto. Übernommene Anlagen bekommen bei der
 * ersten Buchung ihre Eröffnungsbuchung (Anlagekonto an Saldenvortrag). Dazu die Privatnutzung
 * gemieteter und geleaster Fahrzeuge. Frühere Jahre müssen zuerst gebucht sein.
 */
export async function bookDepreciation(actor: string, year: number, today: string): Promise<{ booked: number; vehicles: number }> {
  const { booked, vehicles } = await withActor(actor, (tx) => bookDepreciationInTx(tx, year, today));
  return { booked, vehicles };
}

/**
 * Wie bookDepreciation, in einer laufenden Transaktion mit Audit-Akteur (#3545: zusammen mit dem Jahresabschluss).
 * `summe` ist die gebuchte AfA samt Sonder-AfA, `restbuchwert` der ausgebuchte der Abgänge, beide gezählt wie in afaBuchenStand. Sperrt erst Anlagen und Kostenstellen, dann
 * mit der ersten Buchung die Audit-Kette; wer die Kette selbst sperrt, tut das deshalb danach.
 */
export async function bookDepreciationInTx(
  tx: Tx,
  year: number,
  today: string,
): Promise<{ booked: number; vehicles: number; summe: number; restbuchwert: number }> {
  const beginnMonat = (await loadCompany(tx)).wirtschaftsjahrBeginn;
  if (!canBookYear(year, today, beginnMonat)) {
    const ab = afaBuchbarAb(year, beginnMonat);
    throw new AssetUserError(`Die AfA für ${year} lässt sich ab dem 1. ${MONTHS[Number(ab.slice(5, 7)) - 1]} ${kalenderjahr(ab)} buchen.`);
  }
  const gesperrt = await tx.select().from(schema.assets).orderBy(asc(schema.assets.acquisitionDate), asc(schema.assets.id)).for("update");
  const assets = await withAdditions(tx, gesperrt);
  const books = await openBooks(tx);
  const rows = assets.length
    ? await tx
        .select()
        .from(schema.assetDepreciations)
        .where(
          inArray(
            schema.assetDepreciations.assetId,
            assets.map((a) => a.id),
          ),
        )
    : [];
  const done = new Set(rows.map((r) => `${r.assetId}|${r.year}`));
  const kleinunternehmer = await kleinunternehmerByYear(tx);
  const tax = !nutztHandelsplan(books.rechtsform);
  const minderungen = tax
    ? await iabHerabsetzungen(
        assets.map((asset) => asset.id),
        tx,
      )
    : new Map<string, number>();
  const { missing, mitFehler, todo } = await todoOfYear(tx, books, assets, done, year, kleinunternehmer, tax, minderungen);
  // Ganz abbrechen: Sonst fehlte die AfA dieser Anlage, ohne dass es jemand merkt (#3922)
  if (mitFehler.length > 0) {
    throw new AssetUserError(`${afaPlanFehlerText(afaPlanFehlerListe(mitFehler))} Bis dahin bucht Haben für ${year} keine AfA.`);
  }
  const vehicles = await vehiclesTodo(tx, year, kleinunternehmer(year));
  missing.push(...vehicles.missing);
  // Ein Fahrzeug aus der Zeit vor Haben braucht „In Haben ab“ statt früherer Jahre (#3085)
  const vorHaben =
    vehicles.missing.length > 0
      ? " Lief ein Leasing schon vor deinem ersten Jahr in Haben oder hast du seine Privatnutzung bisher von Hand gebucht, trag beim Fahrzeug „In Haben ab“ ein."
      : "";
  // Benannt wie der Knopf: ein gemietetes oder geleastes Fahrzeug hat keine AfA
  const was = vehicles.missing.length === 0 ? "die AfA" : vehicles.missing.length === missing.length ? "die Privatnutzung" : "AfA und Privatnutzung";
  if (missing.length > 0) throw new AssetUserError(`Zuerst ${was} früherer Jahre buchen: ${missing.join("; ")}.${vorHaben}`);
  if (todo.length === 0 && vehicles.todo.length === 0) throw new AssetUserError(`Für ${year} ist keine AfA (mehr) zu buchen.`);
  // Ab der ersten Buchung sperrt diese Transaktion die Audit-Kette. Stammdatenänderungen nehmen zuerst die Kostenstelle.
  const ids = [...new Set(todo.flatMap(({ asset }) => [asset.kost1Id, asset.kost2Id].filter((id) => id !== null)))];
  if (ids.length > 0) {
    const k = schema.costCenters;
    await tx.select({ id: k.id }).from(k).where(inArray(k.id, ids)).orderBy(asc(k.id)).for("share");
  }
  for (const { asset, plan } of todo) await bookAssetYear(tx, books, asset, plan, year);
  for (const { vehicle, use } of vehicles.todo) await bookVehicleYear(tx, books, vehicle, use, year);
  const summe = todo.reduce((s, { plan }) => s + (plan.row?.depreciation ?? 0) + (plan.row?.specialDepreciation ?? 0), 0);
  const restbuchwert = todo.reduce((s, { plan }) => s + (plan.row?.disposal ?? 0), 0);
  return { booked: todo.length, vehicles: vehicles.todo.length, summe, restbuchwert };
}

/** Festgeschriebene AfA bleibt erhalten. Die Differenz der beiden Pläne wird im jeweiligen Wirtschaftsjahr gebucht. */
export async function bookIabKorrektur(tx: Tx, asset: Asset, vorher: number, nachher: number, kostenstellen: CostCenterCodes): Promise<void> {
  const jahre = await tx
    .select({ year: schema.assetDepreciations.year })
    .from(schema.assetDepreciations)
    .where(eq(schema.assetDepreciations.assetId, asset.id))
    .orderBy(asc(schema.assetDepreciations.year));
  if (jahre.length === 0 || vorher === nachher) return;
  const books = await openBooks(tx);
  for (const { year } of jahre) {
    const kleinunternehmer = await kleinunternehmerInYear(year, tx);
    const zeilen = (minderung: number) => {
      const plan = yearPlan(asset, year, books.wirtschaftsjahrBeginn, kleinunternehmer, true, minderung);
      if (!plan.row) return [];
      const afa = abschreibungsZeilen(books, asset, plan.row, year, plan.minderung, kostenstellen);
      const entnahme = plan.withdrawal ? entnahmePosting(plan.withdrawal.umsatz, plan.withdrawal.value, plan.row.disposal, books.kontenrahmen) : [];
      return [...afa, ...entnahme];
    };
    const differenz = new Map<string, { zeile: PostingLine; betrag: number }>();
    for (const [faktor, minderung] of [
      [-1, vorher],
      [1, nachher],
    ] as const) {
      for (const zeile of zeilen(minderung)) {
        const key = JSON.stringify([zeile.account, zeile.taxCode, zeile.kost1, zeile.kost2]);
        const betrag = (differenz.get(key)?.betrag ?? 0) + faktor * (zeile.debit - zeile.credit);
        differenz.set(key, { zeile, betrag });
      }
    }
    const lines = [...differenz.values()]
      .filter(({ betrag }) => betrag !== 0)
      .map(({ zeile, betrag }) => ({
        ...zeile,
        debit: Math.max(0, betrag),
        credit: Math.max(0, -betrag),
      }));
    if (lines.length)
      await post(tx, books, {
        date: afaBuchungstag({ jahr: year, disposalDate: asset.disposalDate, beginnMonat: books.wirtschaftsjahrBeginn }),
        description: `IAB-Rückabwicklung ${year} · ${asset.name}`,
        sourceType: "asset",
        sourceId: asset.id,
        lines,
      });
  }
}
