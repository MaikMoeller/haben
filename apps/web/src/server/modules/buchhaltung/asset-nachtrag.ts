import {
  additionParts,
  assetAccount,
  assetIssues,
  type Cents,
  depreciationSchedule,
  type ScheduleYear,
  wertgrenzenIssues,
  wirtschaftsjahrNummer,
} from "@haben/core";
import { asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import type { Company } from "../stammdaten/index.ts";
import { scheduleInput } from "./asset-plan.ts";
import { belegNetto, nettoNachMinderung } from "./asset-wertgrenzen.ts";
import { type Asset, type AssetRow, assetsOfDocument } from "./assets.ts";
import { iabHerabsetzungen } from "./iab.ts";

/*
 * Nachträgliche Anschaffungskosten an vorhandenen Anlagen (#3938): laden, wählen und prüfen. Sie entstehen beim Buchen
 * eines Belegs (belege/beleg-anlage.ts); den Rechenweg mit seinen Quellen beschreibt afa-nachtrag.ts in @haben/core.
 */

/** Ergänzt Anlagen um ihre nachträglichen Kosten, älteste zuerst. Jeder Lader von Anlagen geht hier durch, sonst fehlten sie im Plan */
export async function withAdditions(q: Db | Tx, rows: readonly AssetRow[]): Promise<Asset[]> {
  const n = schema.assetAdditions;
  const additions = rows.length
    ? await q
        .select()
        .from(n)
        .where(
          inArray(
            n.assetId,
            rows.map((a) => a.id),
          ),
        )
        .orderBy(asc(n.date), asc(n.createdAt), asc(n.documentAssetNumber))
    : [];
  return rows.map((asset) => ({
    ...asset,
    additions: additions
      .filter((a) => a.assetId === asset.id)
      .map(({ date, amount, documentId, documentAssetNumber }) => ({ date, amount, documentId, documentAssetNumber })),
  }));
}

/**
 * Anschaffungskosten mit allen nachträglichen, für Listen ohne Plan. Die Tabellen stehen im Text: Bei einem Select aus nur
 * einer Tabelle lässt Drizzle ihre Namen weg, und "id" meinte in der Unterabfrage die falsche.
 */
export const totalCost =
  sql<Cents>`"assets"."cost" + coalesce((select sum(n.amount) from asset_additions n where n.asset_id = "assets"."id"), 0)::bigint`.mapWith(Number);

/** Anlagen im Bestand für die Auswahl am Beleg, die jüngste zuerst */
async function assetsForAdditions() {
  const a = schema.assets;
  return db
    .select({ id: a.id, name: a.name, acquisitionDate: a.acquisitionDate, cost: totalCost })
    .from(a)
    .where(isNull(a.disposalDate))
    .orderBy(desc(a.acquisitionDate), asc(a.name), asc(a.id));
}

/** Für die Seite des Belegs: seine Anlagen und, solange er nicht gebucht ist, die zur Auswahl */
export const documentPageAssets = async (documentId: string, booked: boolean) => ({
  anlagen: await assetsOfDocument(documentId),
  vorhandeneAnlagen: booked ? [] : await assetsForAdditions(),
});

/** Die Anlagen zu den IDs mit nachträglichen Kosten; `lock` sperrt sie wie das Buchen der AfA, in derselben Reihenfolge */
export async function assetsForDocument(q: Db | Tx, ids: readonly string[], { lock = false } = {}): Promise<Map<string, Asset>> {
  if (ids.length === 0) return new Map();
  const a = schema.assets;
  const abfrage = q
    .select()
    .from(a)
    .where(inArray(a.id, [...ids]))
    .orderBy(asc(a.acquisitionDate), asc(a.id));
  return new Map((await withAdditions(q, lock ? await abfrage.for("update") : await abfrage)).map((asset) => [asset.id, asset]));
}

/** Was am Beleg zu nachträglichen Kosten feststeht; `net` für die Grenzen von GWG und Sammelposten */
export interface AdditionInput {
  date: string;
  net: Cents;
  kost1Id: string | null;
  kost2Id: string | null;
}

/** Warum die Anlage diese nachträglichen Kosten nicht annimmt; leer = in Ordnung */
export async function additionProblems(q: Db | Tx, company: Company, asset: Asset, input: AdditionInput): Promise<string[]> {
  const beginnMonat = company.wirtschaftsjahrBeginn;
  const jahr = wirtschaftsjahrNummer(input.date, beginnMonat);
  const d = schema.assetDepreciations;
  const [letzte] = await q.select({ year: d.year }).from(d).where(eq(d.assetId, asset.id)).orderBy(desc(d.year)).limit(1);
  // Zuerst: Die Kosten ließen sich in diesem Jahr auch mit anderen Angaben nicht mehr verteilen
  if (letzte && letzte.year >= jahr) return [`Für ${letzte.year} ist die AfA schon gebucht; nachträgliche Anschaffungskosten gehen nur in ein späteres Jahr`];
  const mitNachtrag: Asset = { ...asset, additions: [...asset.additions, { date: input.date, amount: input.net, documentId: "", documentAssetNumber: 1 }] };
  const problems = assetIssues({ ...scheduleInput(mitNachtrag, { beginnMonat }), specialDepreciation: asset.specialDepreciation });
  // Ein Wechsel des Kontenrahmens ließe Beleg und AfA auf verschiedene Konten buchen
  if (assetAccount(asset.kind, asset.method, company.kontenrahmen) !== asset.account)
    problems.push(`Die Anlage steht auf Konto ${asset.account} eines früheren Kontenrahmens`);
  if ((await iabHerabsetzungen([asset.id], q)).has(asset.id))
    problems.push("Mit zugeordnetem Investitionsabzugsbetrag nimmt die Anlage keine nachträglichen Anschaffungskosten an");
  if (input.kost1Id !== asset.kost1Id || input.kost2Id !== asset.kost2Id) problems.push("Die Positionen brauchen dieselbe Kostenstelle wie die Anlage");
  if (problems.length > 0 || jahr !== wirtschaftsjahrNummer(asset.acquisitionDate, beginnMonat)) return problems;
  // R 6.13 Abs. 4 und 5 EStR: Im Jahr der Anschaffung zählt die Summe für die Grenze, danach gibt es keine
  return wertgrenzenIssues(asset.method, (await firstYearNet(q, company)(asset, asset.cost)) + input.net);
}

/** Netto einer Anlage für `kosten` (nettoNachMinderung) zuzüglich der nachträglichen Kosten aus dem Jahr ihrer Anschaffung */
export function firstYearNet(q: Db | Tx, company: Company) {
  const nettoFuer = nettoNachMinderung(q, company);
  const jahr = (datum: string) => wirtschaftsjahrNummer(datum, company.wirtschaftsjahrBeginn);
  return async (asset: Asset, kosten: Cents): Promise<Cents> => {
    const imErsten = asset.additions.filter((a) => jahr(a.date) === jahr(asset.acquisitionDate));
    const netto = await Promise.all(imErsten.map((a) => belegNetto(q, a.documentId, a.documentAssetNumber)));
    return netto.reduce((s, n) => s + n, await nettoFuer(asset, kosten));
  };
}

/**
 * Ein Sammelposten je Jahr, in dem seine Kosten anfielen, mit seiner Zeile im Jahr `year` (R 6.13 Abs. 5 Satz 2 EStR): Die
 * Anlage AVEÜR führt die Sammelposten nach Jahren getrennt.
 */
export function sammelpostenParts(asset: Asset, year: number): { acquisitionDate: string; cost: Cents; year: ScheduleYear }[] {
  // Eine EÜR gibt es nur mit dem Kalenderjahr als Wirtschaftsjahr
  return additionParts(scheduleInput(asset, { beginnMonat: 1 })).flatMap((teil) => {
    const row = depreciationSchedule(teil).find((r) => r.year === year);
    return row ? [{ acquisitionDate: teil.acquisitionDate, cost: teil.cost, year: row }] : [];
  });
}
