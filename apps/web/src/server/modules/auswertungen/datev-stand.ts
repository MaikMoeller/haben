import { addDays, buchungsbetrag, type Cents } from "@haben/core";
import { and, desc, eq, exists, gt, gte, lte, max, ne, or, sql } from "drizzle-orm";
import { darf } from "../../../lib/rollen.ts";
import { isReadOnly, withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { zugangName } from "../../zugang-name.ts";
import { ledgerRangeDerFirma } from "../buchhaltung/index.ts";
import type { DatevExporteur } from "./datev-export.ts";
import { zeilenJeBuchung } from "./datev-journal.ts";

/*
 * Was die Steuerberatung seit dem letzten DATEV-Export noch nicht kennt (#4056). Buchungen sind ab dem Commit
 * festgeschrieben, es genügt also der Vergleich mit den später dazugekommenen. „Später“ heißt: weiter hinten in der Kette
 * des Änderungsprotokolls (`audit_log.seq`). Sie ist lückenlos in der Reihenfolge der Commits; nach `created_at`, dem Beginn
 * der Transaktion, fiele eine Buchung durch, deren Transaktion vor dem Export begann und erst danach fertig war.
 */

const { auditLog, datevExports, invoices, journalEntries, journalLines } = schema;

/** Höchstens so viele Buchungen nennt die Liste, die neuesten zuerst; gezählt werden alle */
export const DATEV_STAND_HOECHSTENS = 100;

export interface DatevStandBuchung {
  id: string;
  date: string;
  /** Buchungstext mit der Nummer der Rechnung oder des Belegs, wie im Journal */
  description: string;
  betrag: Cents;
}

export interface DatevStand {
  /** Der jüngste Export mit Tagen im gewählten Zeitraum, bei Auswahl des Jahres etwa der eines Monats */
  am: Date;
  person: string | null;
  von: string;
  bis: string;
  /** Ob er den gewählten Zeitraum ganz enthält; sonst sind nur schon exportierte Tage verglichen */
  ganz: boolean;
  neu: number;
  stornos: number;
  buchungen: DatevStandBuchung[];
}

/**
 * Hält einen fertigen Stapel fest: Zeitraum und letzte enthaltene Buchung. Nur für den Inhaber und nur nach dem Knopf in
 * Haben (`festhalten`); der Zugang der Steuerberatung schreibt nie (#452), ebenso wenig eine Instanz, die nur liest.
 */
export async function exportFesthalten(
  exporteur: DatevExporteur | undefined,
  zeitraum: { periodFrom: string; periodTo: string },
  buchungen: string[],
): Promise<void> {
  if (!exporteur?.festhalten || !darf(exporteur.role, "inhaber") || isReadOnly()) return;
  await withActor(exporteur.id, async (tx) => {
    await tx.insert(datevExports).values({ ...zeitraum, lastEntryId: await letzteBuchung(tx, buchungen), createdBy: exporteur.id });
  });
}

/** Die zuletzt gebuchte unter diesen Buchungen, null ohne Buchung */
async function letzteBuchung(tx: Tx, ids: string[]): Promise<string | null> {
  if (ids.length === 0) return null;
  const [row] = await tx
    .select({ id: auditLog.rowId })
    .from(auditLog)
    .where(and(eq(auditLog.tableName, "journal_entries"), eq(auditLog.action, "INSERT"), sql`${auditLog.rowId} = any(${sql.param(ids)}::text[])`))
    .orderBy(desc(auditLog.seq))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Der letzte Export zum gewählten Zeitraum und was nach dem Export in seine Tage gebucht wurde; null ohne Export. Das Jahr
 * zählt auch nach Exporten je Monat: Für jeden Tag gilt der letzte Export, der ihn enthält, noch nicht exportierte Tage
 * zählen nicht als Änderung.
 */
export async function datevExportStand(year: number, zeitraum?: string): Promise<DatevStand | null> {
  const { from: von, to } = await ledgerRangeDerFirma(year, zeitraum);
  const bis = addDays(to, -1);
  const letzter = await letzterExport(von, bis);
  if (!letzter) return null;
  const exportiert = await exportierteZeitraeume(von, bis);
  const fehlt = (b: { date: string; seq: number }) => {
    const enthalten = exportiert.filter((e) => e.von <= b.date && b.date <= e.bis).map((e) => e.seq);
    return enthalten.length > 0 && b.seq > Math.max(...enthalten);
  };
  const spaeter = (await gebuchtNach(Math.min(...exportiert.map((e) => e.seq)), von, bis)).filter(fehlt);
  const stornos = spaeter.filter((b) => b.storno).length;
  return {
    am: letzter.am,
    person: letzter.person,
    von: letzter.von,
    bis: letzter.bis,
    ganz: letzter.von <= von && bis <= letzter.bis,
    neu: spaeter.length - stornos,
    stornos,
    buchungen: await mitBetrag(spaeter.slice(0, DATEV_STAND_HOECHSTENS)),
  };
}

/** Der Eintrag, mit dem eine Buchung ins Änderungsprotokoll kam; sein `seq` ist ihre Stelle in der Reihenfolge der Commits */
const alsGebucht = (id: typeof journalEntries.id | typeof datevExports.lastEntryId) =>
  and(eq(auditLog.tableName, "journal_entries"), eq(auditLog.action, "INSERT"), sql`${auditLog.rowId} = ${id}::text`);

const mitTagenIn = (von: string, bis: string) => and(lte(datevExports.periodFrom, bis), gte(datevExports.periodTo, von));

/** Der jüngste Export mit Tagen im Zeitraum */
async function letzterExport(von: string, bis: string) {
  const e = datevExports;
  const [row] = await db
    .select({ am: e.createdAt, person: zugangName(e.createdBy), von: e.periodFrom, bis: e.periodTo })
    .from(e)
    .leftJoin(schema.user, eq(schema.user.id, e.createdBy))
    .where(mitTagenIn(von, bis))
    .orderBy(desc(e.createdAt), desc(e.id))
    .limit(1);
  return row;
}

/**
 * Je exportiertem Zeitraum die Stelle der Kette, bis zu der er exportiert ist; 0 = nur leere Stapel, die Kette beginnt mit 1.
 * Zusammengefasst, damit häufiges Exportieren die Anzeige nicht langsamer macht: Ein Jahr hat höchstens 17 Zeiträume.
 */
async function exportierteZeitraeume(von: string, bis: string) {
  const e = datevExports;
  const rows = await db
    .select({ von: e.periodFrom, bis: e.periodTo, seq: max(auditLog.seq) })
    .from(e)
    .leftJoin(auditLog, alsGebucht(e.lastEntryId))
    .where(mitTagenIn(von, bis))
    .groupBy(e.periodFrom, e.periodTo);
  return rows.map((row) => ({ ...row, seq: row.seq ?? 0 }));
}

/**
 * Buchungen mit Datum im Zeitraum, die nach dieser Stelle der Kette dazukamen, die neuesten zuerst. Eine Stornorechnung hat
 * als eigener Beleg keinen Verweis auf die stornierte Buchung (`reversesId`), zählt aber wie eine Gegenbuchung als Storno.
 * Reine Meldebuchungen ohne Betrag (`advanceReportingPosting`) fehlen, denn der Stapel enthält sie auch nicht.
 */
function gebuchtNach(seq: number, von: string, bis: string) {
  const j = journalEntries;
  const mitBetraegen = db
    .select({ id: journalLines.id })
    .from(journalLines)
    .where(and(eq(journalLines.entryId, j.id), or(ne(journalLines.debit, 0), ne(journalLines.credit, 0))));
  return db
    .select({
      id: j.id,
      date: j.date,
      description: j.description,
      kontenrahmen: j.kontenrahmen,
      storno: sql<boolean>`${j.reversesId} is not null or ${invoices.id} is not null`,
      seq: auditLog.seq,
    })
    .from(j)
    .innerJoin(auditLog, alsGebucht(j.id))
    .leftJoin(invoices, and(eq(j.sourceType, "invoice"), eq(invoices.id, j.sourceId), eq(invoices.kind, "storno")))
    .where(and(gte(j.date, von), lte(j.date, bis), gt(auditLog.seq, seq), exists(mitBetraegen)))
    .orderBy(desc(j.date), desc(auditLog.seq));
}

async function mitBetrag(zeilen: Awaited<ReturnType<typeof gebuchtNach>>): Promise<DatevStandBuchung[]> {
  const byEntry = await zeilenJeBuchung(zeilen);
  return zeilen.map(({ id, date, description, kontenrahmen }) => ({ id, date, description, betrag: buchungsbetrag(kontenrahmen, byEntry.get(id) ?? []) }));
}
