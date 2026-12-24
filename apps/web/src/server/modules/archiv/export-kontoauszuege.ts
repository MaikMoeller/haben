import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { bankAccountArchivedSql } from "../../db/bank-open.ts";
import { db, schema } from "../../db/index.ts";
import { loadFile } from "../../storage.ts";
import { csv, iso, money } from "./csv.ts";
import { EXTENSIONS, safeName } from "./export-paths.ts";
import type { ArchiveFile } from "./export-zip.ts";
import { yearEnd, yearStart } from "./jahr.ts";

/*
 * Kontoauszüge im Jahresarchiv (#2546): jeder Auszug, dessen Zeitraum das Jahr berührt, auch Entwürfe und stornierte,
 * mit seiner Datei unter `bank/kontoauszuege/<Auszug-ID>/`. `bank/kontoauszug-umsaetze.csv` verbindet ihn über die
 * Umsatz-ID mit `bank/<IBAN>/umsaetze.csv`
 * (im Archiv des Jahres, in dem der Umsatz gebucht ist). Ausgeschlossene Konten ohne Buchung (#462, #580) fehlen.
 */

const AUSZUG_HEADER = ["Konto", "Auszugsnummer", "Von", "Bis", "Anfangssaldo", "Endsaldo", "Festgeschrieben", "Storniert", "Datei", "Auszug-ID"];
const UMSATZ_HEADER = ["Auszug-ID", "Buchungsdatum", "Betrag", "Gegenpartei", "Umsatz-ID"];

function auszuegeDesJahres(year: number) {
  const s = schema.bankStatements;
  const a = schema.bankAccounts;
  return db
    .select({ auszug: s, iban: a.iban, konto: a.name, storniert: schema.bankStatementCancellations.createdAt })
    .from(s)
    .innerJoin(a, eq(a.id, s.bankAccountId))
    .leftJoin(schema.bankStatementCancellations, eq(schema.bankStatementCancellations.statementId, s.id))
    .where(and(gte(s.periodTo, yearStart(year)), lte(s.periodFrom, yearEnd(year)), bankAccountArchivedSql("bank_statements.bank_account_id")))
    .orderBy(asc(s.periodFrom), asc(s.createdAt), asc(s.id));
}

/** Pfad der Datei relativ zu `bank/`; die ID hält gleichnamige Dateien auseinander */
function dateiPfad(s: typeof schema.bankStatements.$inferSelect): string {
  const name = safeName(s.filename.replace(/\.[^.]+$/, ""), 100, "Kontoauszug");
  return `kontoauszuege/${s.id}/${name}.${EXTENSIONS[s.mimeType] ?? "bin"}`;
}

export async function* kontoauszugFiles(year: number, problems: string[]): AsyncGenerator<ArchiveFile> {
  const rows = await auszuegeDesJahres(year);
  if (rows.length === 0) return;
  yield {
    path: "bank/kontoauszuege.csv",
    content: csv(
      AUSZUG_HEADER,
      rows.map(({ auszug: s, iban, konto, storniert }) => [
        iban ?? konto,
        s.number,
        s.periodFrom,
        s.periodTo,
        money(s.openingBalance),
        money(s.closingBalance),
        iso(s.lockedAt),
        iso(storniert),
        dateiPfad(s),
        s.id,
      ]),
    ),
    compress: true,
  };
  yield await umsatzZuordnung(rows.map((r) => r.auszug.id));
  for (const { auszug } of rows) {
    try {
      yield { path: `bank/${dateiPfad(auszug)}`, content: new Uint8Array(await loadFile(auszug.sha256)), compress: false };
    } catch {
      problems.push(`Kontoauszug ${auszug.id}: Datei ${auszug.filename} nicht lesbar.`);
    }
  }
}

async function umsatzZuordnung(ids: string[]): Promise<ArchiveFile> {
  const v = schema.bankStatementTransactions;
  const t = schema.bankTransactions;
  const rows = await db
    .select({ auszug: v.statementId, datum: t.bookingDate, betrag: t.amount, gegenpartei: t.counterpartyName, umsatz: t.id })
    .from(v)
    .innerJoin(t, eq(t.id, v.transactionId))
    .where(inArray(v.statementId, ids))
    .orderBy(asc(v.statementId), asc(t.bookingDate), asc(t.id));
  return {
    path: "bank/kontoauszug-umsaetze.csv",
    content: csv(
      UMSATZ_HEADER,
      rows.map((r) => [r.auszug, r.datum, money(r.betrag), r.gegenpartei, r.umsatz]),
    ),
    compress: true,
  };
}
