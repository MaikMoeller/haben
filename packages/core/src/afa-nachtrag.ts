import type { AssetMethod, ScheduleAsset, ScheduleYear } from "./afa.ts";
import { afaJahr, jahresbeginn, monthIndex } from "./afa-stufenplan.ts";
import type { Cents } from "./money.ts";

/*
 * Nachträgliche Anschaffungskosten an einem vorhandenen Anlagegut (#3938). Gebuchte Jahre bleiben, gerechnet wird ab dem Jahr
 * der Kosten:
 * - Jahr der Anschaffung: Sie zählen wie die ursprünglichen Kosten.
 * - Linear und degressiv: weitere AfA nach Buchwert zuzüglich der Kosten (H 7.3 EStH) und Restnutzungsdauer (H 7.4 EStH, beide
 *   nach BFH vom 25.11.1970, BStBl 1971 II S. 142), im Jahr ihrer Entstehung, als wären sie zu dessen Beginn aufgewendet worden (R 7.4 Abs. 9 Satz 3 EStR). Die
 *   Restnutzungsdauer bleibt; neu geschätzt wird sie nicht.
 * - GWG: im Jahr ihrer Entstehung ganz Betriebsausgabe, unabhängig von der Höhe (R 6.13 Abs. 4 EStR).
 * - Sammelposten: Sie gehören zum Sammelposten des Jahres, in dem sie anfallen, mit eigenen fünf Jahren (R 6.13 Abs. 5
 *   Satz 2 und 3 EStR; BMF vom 30.09.2010, Rn. 10).
 * Quelle der Richtlinien und Hinweise: Amtliches Einkommensteuer-Handbuch 2025, https://esth.bundesfinanzministerium.de
 */

export interface AssetAddition {
  /** ISO-Datum der Entstehung */
  date: string;
  amount: Cents;
}

type Rechnen = (asset: ScheduleAsset, untilYear?: number) => ScheduleYear[];

const summe = (additions: readonly AssetAddition[]): Cents => additions.reduce((s, a) => s + a.amount, 0);

/** Methoden, bei denen nachträgliche Kosten eines späteren Jahres für sich laufen statt mit dem Buchwert der Anlage */
export const hasSeparateAdditions = (method: AssetMethod): boolean => method === "gwg" || method === "sammelposten";

/** Nachträgliche Kosten aus dem Jahr der Anschaffung in den Anschaffungskosten; an einer übernommenen Anlage kommen sie zu ihrem Restbuchwert */
export function withFirstYearAdditions(asset: ScheduleAsset): ScheduleAsset {
  if (!asset.additions?.length || asset.opening) return asset;
  const erstesJahr = afaJahr(asset.acquisitionDate, asset);
  const imErsten = asset.additions.filter((a) => afaJahr(a.date, asset) === erstesJahr);
  return { ...asset, cost: asset.cost + summe(imErsten), additions: asset.additions.filter((a) => !imErsten.includes(a)) };
}

/** Anschaffungskosten einschließlich der nachträglichen bis zum Ende des Jahres; ohne Jahr alle */
export const costUntil = (asset: Pick<ScheduleAsset, "cost" | "additions" | "beginnMonat">, year = Infinity): Cents =>
  asset.cost + summe((asset.additions ?? []).filter((a) => afaJahr(a.date, asset) <= year));

/** Nachträgliche Kosten eines Jahres */
export const additionsIn = (asset: Pick<ScheduleAsset, "additions" | "beginnMonat">, year: number): Cents =>
  summe((asset.additions ?? []).filter((a) => afaJahr(a.date, asset) === year));

/** Was gegen die nachträglichen Kosten spricht; die aus dem Jahr der Anschaffung stehen schon in den Kosten (withFirstYearAdditions) */
export function additionIssues(eingabe: ScheduleAsset): string[] {
  const alle = eingabe.additions ?? [];
  if (alle.length === 0) return [];
  const asset = withFirstYearAdditions(eingabe);
  const vorDatum = (tag: string | null | undefined) => tag && alle.some((a) => a.date < tag);
  const issues: string[] = [];
  if (alle.some((a) => a.amount <= 0)) issues.push("Nachträgliche Anschaffungskosten müssen positiv sein");
  if (vorDatum(asset.acquisitionDate)) issues.push("Nachträgliche Anschaffungskosten liegen vor der Anschaffung");
  else if (vorDatum(asset.opening?.date))
    issues.push("Nachträgliche Anschaffungskosten liegen vor dem ersten Tag in Haben; sie gehören in den Restbuchwert der Übernahme");
  if (alle.some((a) => asset.disposalDate && a.date > asset.disposalDate)) issues.push("Nachträgliche Anschaffungskosten liegen nach dem Abgang");
  return [...issues, ...laterIssues(asset, asset.additions ?? [])];
}

const NUR_ERSTES_JAHR = "nur im Jahr der Anschaffung und nicht an einer übernommenen Anlage";

/** Grenzen bei Kosten nach dem Jahr der Anschaffung: Wo die Restnutzungsdauer neu zu schätzen wäre oder eine Quelle fehlt, rechnet Haben nicht */
function laterIssues(asset: ScheduleAsset, spaetere: readonly AssetAddition[]): string[] {
  if (spaetere.length === 0) return [];
  if (asset.method === "elektro") return [`Zur AfA nach § 7 Abs. 2a EStG rechnet Haben nachträgliche Anschaffungskosten ${NUR_ERSTES_JAHR}`];
  // § 7a Abs. 1 EStG: Im Begünstigungszeitraum bemisst sich die AfA anders, nach den erhöhten Anschaffungskosten
  if (asset.specialDepreciation?.some(({ amount }) => amount > 0)) return [`Mit Sonder-AfA rechnet Haben nachträgliche Anschaffungskosten ${NUR_ERSTES_JAHR}`];
  if (hasSeparateAdditions(asset.method)) return [];
  if (asset.method === "digital")
    return [`Zu einem Wirtschaftsgut mit einem Jahr Nutzungsdauer rechnet Haben nachträgliche Anschaffungskosten ${NUR_ERSTES_JAHR}`];
  const ende = monthIndex(asset.acquisitionDate) + (asset.usefulLifeMonths ?? 0);
  if (spaetere.every((a) => monthIndex(a.date) < ende)) return [];
  return [
    "Die Nutzungsdauer der Anlage ist bei den nachträglichen Anschaffungskosten abgelaufen; sie lassen sich nicht mehr verteilen. Klär mit der Steuerberatung, wie du sie erfasst",
  ];
}

/** GWG oder Sammelposten und jede nachträgliche Zahlung eines späteren Jahres als eigenes Gut mit eigenem Plan */
export function additionParts(eingabe: ScheduleAsset): ScheduleAsset[] {
  const { additions = [], ...asset } = withFirstYearAdditions(eingabe);
  return [asset, ...additions.map((a) => ({ ...asset, acquisitionDate: a.date, cost: a.amount, opening: null }))];
}

/** Plan mit nachträglichen Kosten nach dem Jahr der Anschaffung; die degressive AfA nimmt sie selbst auf (stepSchedule) */
export function additionSchedule(asset: ScheduleAsset, untilYear: number | undefined, rechnen: Rechnen): ScheduleYear[] {
  return hasSeparateAdditions(asset.method)
    ? zusammen(additionParts(asset).flatMap((teil) => rechnen(teil, untilYear)))
    : linearMitNachtrag(asset, untilYear, rechnen);
}

/** Zeilen mehrerer Pläne je Jahr addiert */
function zusammen(rows: readonly ScheduleYear[]): ScheduleYear[] {
  const jahre = [...new Set(rows.map((r) => r.year))].sort((a, b) => a - b);
  return jahre.map((year) => {
    const eigene = rows.filter((r) => r.year === year);
    const von = (feld: "opening" | "addition" | "depreciation" | "disposal" | "closing") => eigene.reduce((s, r) => s + r[feld], 0);
    return { year, opening: von("opening"), addition: von("addition"), depreciation: von("depreciation"), disposal: von("disposal"), closing: von("closing") };
  });
}

/** Linear: bis zum Vorjahr der alte Plan, dann Buchwert und Kosten auf die Restnutzungsdauer; je Jahr mit Kosten einmal */
function linearMitNachtrag(asset: ScheduleAsset, untilYear: number | undefined, rechnen: Rechnen): ScheduleYear[] {
  const { additions = [], ...ohne } = asset;
  const jahr = Math.min(...additions.map((a) => afaJahr(a.date, asset)));
  const kosten = additionsIn(asset, jahr);
  const erstesJahr = afaJahr(asset.opening?.date ?? asset.acquisitionDate, asset);
  const vorher = jahr > erstesJahr ? rechnen({ ...ohne, disposalDate: null }, jahr - 1).filter((r) => r.year < jahr) : [];
  const buchwert = vorher.at(-1)?.closing ?? asset.opening?.bookValue ?? 0;
  const [erste, ...weitere] = rechnen(
    {
      ...ohne,
      cost: asset.cost + kosten,
      opening: { date: jahr > erstesJahr ? jahresbeginn(jahr, asset) : asset.opening!.date, bookValue: buchwert + kosten },
      additions: additions.filter((a) => afaJahr(a.date, asset) !== jahr),
    },
    untilYear,
  );
  return [...vorher, { ...erste!, opening: buchwert, addition: kosten }, ...weitere];
}
