import type { ParsedStatement } from "@haben/import";
import { AMAZON_ABRECHNUNGSWAEHRUNGEN } from "@haben/core";
import { and, asc, eq, gte, isNotNull, isNull, notInArray, or, type SQL } from "drizzle-orm";
import { db, type Db, schema, type Tx } from "../../db/index.ts";
import type { AmazonReportErgebnis } from "../../db/schema.ts";
import type { AbrufBezug } from "../abrufprotokoll/index.ts";

/*
 * Protokoll der Amazon-Abrechnungen (#1947). storeStatement schreibt für jede übernommene Abrechnung eine Zeile, aus
 * der Datei (quelle datei, ohne Report-ID) wie aus dem Abruf (quelle api). Der Abruf schreibt außerdem Versuche ohne
 * Übernahme. Abgeschlossen ist eine Report-ID, wenn sie übernommen ist oder nicht in Euro vorliegt; der Teilindex
 * amazon_settlement_reports_abgeschlossen lässt das je Report-ID nur einmal zu. Der Dateiimport prüft das Protokoll
 * nicht: Er läuft immer, damit sich ein Abruf von Hand korrigieren lässt.
 */

const t = schema.amazonSettlementReports;

/**
 * Abgeschlossen: übernommen, oder als Fremdwährung abgelegt. Eine Abrechnung in GBP, PLN oder SEK, die der Abruf vor #2565 als
 * Fremdwährung ablegte, gilt nicht mehr als abgeschlossen: Haben übernimmt sie jetzt, der nächste Abruf holt sie nach. Das
 * Gegenstück steht im Teilindex amazon_settlement_reports_abgeschlossen (schema.ts).
 */
const abgeschlossen = (): SQL => {
  const fremd = and(eq(t.ergebnis, "fremdwaehrung"), or(isNull(t.currency), notInArray(t.currency, [...AMAZON_ABRECHNUNGSWAEHRUNGEN])));
  return or(eq(t.ergebnis, "uebernommen"), fremd)!;
};
const istAbgeschlossen = (r: { ergebnis: AmazonReportErgebnis; currency: string | null }) =>
  r.ergebnis === "uebernommen" || (r.ergebnis === "fremdwaehrung" && !(r.currency && AMAZON_ABRECHNUNGSWAEHRUNGEN.includes(r.currency)));

export async function protokolliereAmazonUebernahme(
  tx: Tx,
  statement: ParsedStatement,
  ziel: { accountId: string; importId: string; reportId: string | null },
): Promise<void> {
  await tx.insert(schema.amazonSettlementReports).values({
    reportId: ziel.reportId,
    settlementId: statement.settlementId ?? null,
    marketplace: statement.marketplace ?? null,
    currency: statement.currency,
    periodFrom: statement.periodFrom ?? null,
    periodTo: statement.periodTo ?? null,
    ergebnis: "uebernommen",
    bankAccountId: ziel.accountId,
    bankImportId: ziel.importId,
    quelle: ziel.reportId ? "api" : "datei",
  });
}

export interface AmazonVersuch {
  reportId: string;
  ergebnis: Exclude<AmazonReportErgebnis, "uebernommen">;
  settlementId?: string;
  marketplace?: string;
  currency?: string;
  periodFrom?: string;
  periodTo?: string;
  meldung?: string;
}

/** Ein Report des Abrufs ohne Übernahme */
export async function protokolliereAmazonVersuch(tx: Tx, v: AmazonVersuch): Promise<void> {
  await tx.insert(schema.amazonSettlementReports).values({
    reportId: v.reportId,
    settlementId: v.settlementId ?? null,
    marketplace: v.marketplace ?? null,
    currency: v.currency ?? null,
    periodFrom: v.periodFrom ?? null,
    periodTo: v.periodTo ?? null,
    ergebnis: v.ergebnis,
    meldung: v.meldung?.slice(0, 500) ?? null,
    quelle: "api",
  });
}

/**
 * Die API-Reports, die seit dem Start eines Amazon-Laufs ins Protokoll kamen (#2874). Amazon läuft höchstens einmal je
 * Prozess, deshalb genügt der Startzeitpunkt; Dateiimporte tragen `quelle = 'datei'` und gehören nicht dazu.
 */
export async function amazonBerichteSeit(gestartet: Date): Promise<AbrufBezug[]> {
  const rows = await db
    .select({
      reportId: t.reportId,
      settlementId: t.settlementId,
      marketplace: t.marketplace,
      periodFrom: t.periodFrom,
      periodTo: t.periodTo,
      ergebnis: t.ergebnis,
      bankAccountId: t.bankAccountId,
    })
    .from(t)
    .where(and(eq(t.quelle, "api"), gte(t.createdAt, gestartet)))
    .orderBy(asc(t.createdAt), asc(t.id));
  return rows.map((r) => ({
    art: "amazon_report",
    reportId: r.reportId ?? "",
    settlementId: r.settlementId,
    marketplace: r.marketplace,
    von: r.periodFrom,
    bis: r.periodTo,
    ergebnis: r.ergebnis,
    kontoId: r.bankAccountId,
  }));
}

/** Report-IDs, die der Abruf nicht mehr laden muss */
export async function abgeschlosseneAmazonReports(leser: Tx | Db): Promise<Set<string>> {
  const rows = await leser
    .select({ reportId: t.reportId })
    .from(t)
    .where(and(isNotNull(t.reportId), abgeschlossen()));
  return new Set(rows.map((r) => r.reportId!));
}

export async function amazonReportAbgeschlossen(tx: Tx, reportId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: t.id })
    .from(t)
    .where(and(eq(t.reportId, reportId), abgeschlossen()))
    .limit(1);
  return row !== undefined;
}

export interface OffenerAmazonVersuch {
  ergebnis: "kein_konto" | "mehrdeutig" | "fehler" | "kein_kurs";
  marketplace: string | null;
  settlementId: string | null;
}

/** Je nicht abgeschlossener Report-ID der letzte Versuch (nach created_at, dann id) */
export async function offeneAmazonVersuche(leser: Tx | Db): Promise<Map<string, OffenerAmazonVersuch>> {
  const rows = await leser
    .select({ reportId: t.reportId, ergebnis: t.ergebnis, currency: t.currency, marketplace: t.marketplace, settlementId: t.settlementId })
    .from(t)
    .where(isNotNull(t.reportId))
    .orderBy(asc(t.createdAt), asc(t.id));
  const abgeschlossen = new Set(rows.filter(istAbgeschlossen).map((r) => r.reportId!));
  const offen = new Map<string, OffenerAmazonVersuch>();
  for (const r of rows) {
    if (abgeschlossen.has(r.reportId!)) continue;
    offen.set(r.reportId!, { ergebnis: r.ergebnis as OffenerAmazonVersuch["ergebnis"], marketplace: r.marketplace, settlementId: r.settlementId });
  }
  return offen;
}

/** Settlement-IDs, die übernommen sind, aus Datei oder Abruf */
export async function uebernommeneAmazonSettlements(leser: Tx | Db): Promise<Set<string>> {
  const rows = await leser
    .select({ settlementId: t.settlementId })
    .from(t)
    .where(and(isNotNull(t.settlementId), eq(t.ergebnis, "uebernommen")));
  return new Set(rows.map((r) => r.settlementId!));
}
