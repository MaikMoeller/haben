import { entnahmeUmsatz, isKapitalgesellschaft, kalenderjahr, type AssetWithdrawal, type Rechtsform } from "@haben/core";
import { and, eq, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { kleinunternehmerHistory, lastDayOfMonth } from "../stammdaten/index.ts";

/*
 * Abgang einer Anlage als Entnahme ins Privatvermögen (#1970, docs/anlagen.md): Entnahmewert, Umsatzsteuer und Zeile 19
 * der EÜR aus dem Anlagenverzeichnis. Die Regeln stehen in @haben/core (afa-entnahme.ts). Wie bei der Privatnutzung bucht
 * das Journal die Entnahme erst mit der AfA des Jahres; Voranmeldung und EÜR nehmen sie bis dahin von hier.
 */

type AssetRow = typeof schema.assets.$inferSelect;

/** Entnahme im Jahr des Abgangs; die Umsatzsteuer nach dem Stand als Kleinunternehmer im Monat der Entnahme */
export function withdrawalForYear(asset: AssetRow, year: number, kleinunternehmer: (month: number) => boolean) {
  // Kalenderjahr (#2880): Entnahme und Privatnutzung gibt es nur im Einzelunternehmen und in der GbR; ein abweichendes Wirtschaftsjahr gibt es nur für GmbH und UG (#701)
  if (!asset.disposalWithdrawal || !asset.disposalDate || kalenderjahr(asset.disposalDate) !== year) return null;
  const month = Number(asset.disposalDate.slice(5, 7));
  return {
    date: asset.disposalDate,
    month,
    value: asset.disposalWithdrawal.value,
    umsatz: entnahmeUmsatz(asset.disposalWithdrawal, kleinunternehmer(month)),
  };
}

/** Warum die Entnahme so nicht geht, oder null. In GmbH und UG wäre sie eine verdeckte Gewinnausschüttung. */
export function withdrawalProblem(asset: { disposalDate: string | null; disposalWithdrawal: AssetWithdrawal | null }, rechtsform: Rechtsform): string | null {
  if (!asset.disposalWithdrawal) return null;
  if (isKapitalgesellschaft(rechtsform)) return "Die Entnahme einer Anlage gibt es nur im Einzelunternehmen.";
  if (!asset.disposalDate) return "Eine Entnahme braucht ein Abgangsdatum.";
  return null;
}

export const sameWithdrawal = (a: AssetWithdrawal | null, b: AssetWithdrawal | null): boolean =>
  a === null || b === null ? a === b : a.value === b.value && a.inputVat === b.inputVat;

/**
 * Entnommene Anlagen mit Umsatzsteuer: Kz 81 (regelbesteuert) bzw. Kz 48 (Kleinunternehmer), ohne nicht steuerbare; liest das Jahr
 * einmal, danach je Monat
 */
export async function assetWithdrawalsByMonth(year: number, q: Db | Tx = db) {
  const assets = await q.select().from(schema.assets);
  const history = await kleinunternehmerHistory(q);
  const kleinunternehmer = (m: number) => history(lastDayOfMonth(year, m));
  const withdrawals = assets.flatMap((asset) => {
    const withdrawal = withdrawalForYear(asset, year, kleinunternehmer);
    if (!withdrawal || withdrawal.umsatz.steuer === "nichtSteuerbar" || withdrawal.umsatz.base === 0) return [];
    return [{ month: withdrawal.month, assetId: asset.id, name: asset.name, date: withdrawal.date, ...withdrawal.umsatz }];
  });
  return (month: number) => withdrawals.filter((w) => w.month === month);
}

/**
 * Vorbelegung „Beim Kauf Vorsteuer gezogen“ (§ 3 Abs. 1b Satz 2 UStG): Der Anschaffungsbeleg hat ganz oder teilweise Vorsteuer
 * abgezogen; bei mehreren Anlagen aus einem Beleg (#1469) zählen nur die Positionen dieser Anlage. Eine Position ohne Nummer gehört zur ersten
 */
export async function documentInputVat(documentId: string, assetNumber: number | null, q: Db | Tx = db): Promise<boolean> {
  const d = schema.documents;
  const [doc] = await q
    .select({ tax: d.tax, abzug: d.vorsteuerAbzug, anteil: d.vorsteuerAnteil, weitere: d.furtherAssets })
    .from(d)
    .where(eq(d.id, documentId));
  if (!doc?.abzug) return false;
  if (!doc.weitere?.length) return doc.tax > 0 && doc.anteil !== 0;
  const s = schema.documentSplits;
  const positionen = await q
    .select({ tax: s.tax, anteil: s.vorsteuerAnteil })
    .from(s)
    .where(and(eq(s.documentId, documentId), sql`coalesce(${s.assetNumber}, 1) = ${assetNumber ?? 1}`));
  return positionen.some((p) => p.tax > 0 && (p.anteil ?? doc.anteil) !== 0);
}
