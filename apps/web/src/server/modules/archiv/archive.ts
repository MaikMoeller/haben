import { and, asc, between, count, desc, eq, gte, ilike, lte, or, sql, type SQL } from "drizzle-orm";
import { datevAufladung, datevFieldWithoutNumber, datevInternalId, datevOpenBooking } from "./datev-belegnummer.ts";
import { mimeTypeOf, type ArchiveKind } from "./archive-store.ts";
import { bwaZeitraum } from "@haben/core";
import { loadCompany, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { loadFile } from "../../storage.ts";

// Ablegen und Prüfen stehen in archive-store.ts; die Namen bleiben hier erreichbar, wie sie vorher hier standen
export {
  addArchiveFile,
  ARCHIVE_KINDS,
  ArchiveError,
  assertNoDatevOverlap,
  BB_ORIGINAL_NOTE,
  MAX_ARCHIVE_SIZE,
  type ArchiveKind,
  type ArchiveUploadResult,
} from "./archive-store.ts";

/**
 * Legt eine Originaldatei aus einem automatischen Abruf in der Transaktion des Aufrufers ab (z. B. Finanzberichte der
 * App-Stores); die Datei selbst muss vorher mit storeFile geschrieben sein. Liegt dieselbe Datei schon im Archiv, gilt
 * deren Eintrag.
 */
export async function archiveFetchedFile(
  tx: Tx,
  file: { bytes: Uint8Array; sha256: string; filename: string; kind: ArchiveKind; year: number; note: string; meta?: Record<string, unknown> },
): Promise<string> {
  const [existing] = await tx.select({ id: schema.archiveFiles.id }).from(schema.archiveFiles).where(eq(schema.archiveFiles.sha256, file.sha256));
  if (existing) return existing.id;
  const [row] = await tx
    .insert(schema.archiveFiles)
    .values({
      kind: file.kind,
      year: file.year,
      filename: file.filename.slice(0, 200),
      sha256: file.sha256,
      mimeType: mimeTypeOf(file.bytes, file.filename),
      size: file.bytes.byteLength,
      note: file.note.slice(0, 500),
      meta: file.meta ?? null,
    })
    .returning({ id: schema.archiveFiles.id });
  return row!.id;
}

export async function listArchiveFiles() {
  return db
    .select({
      id: schema.archiveFiles.id,
      kind: schema.archiveFiles.kind,
      year: schema.archiveFiles.year,
      filename: schema.archiveFiles.filename,
      mimeType: schema.archiveFiles.mimeType,
      size: schema.archiveFiles.size,
      sha256: schema.archiveFiles.sha256,
      note: schema.archiveFiles.note,
      meta: schema.archiveFiles.meta,
      uploadedAt: schema.archiveFiles.uploadedAt,
    })
    .from(schema.archiveFiles)
    .orderBy(desc(schema.archiveFiles.year), asc(schema.archiveFiles.kind), asc(schema.archiveFiles.filename));
}

export async function loadArchiveFile(id: string) {
  const [row] = await db.select().from(schema.archiveFiles).where(eq(schema.archiveFiles.id, id));
  if (!row) return null;
  return { ...row, bytes: await loadFile(row.sha256) };
}

/** Felder einer Buchung des DATEV-Stapels, wie sie Abgleich und Liste prüfen */
const datevFields = {
  number: "datev_bookings.voucher_field1",
  link: "datev_bookings.document_link",
  file: "datev_bookings.file_id",
  date: "datev_bookings.date",
  contra: "datev_bookings.contra_account",
};

export async function listDatevBookings(filter: { year: number; search: string; unmatched: boolean; page: number; aufladung?: boolean }) {
  const company = await loadCompany();
  const { from, to } = await periodBounds(filter.year, undefined, company);
  const jahr = between(schema.datevBookings.date, from, to);
  const conditions: SQL[] = [];
  if (filter.search.trim()) {
    const term = `%${filter.search.trim()}%`;
    conditions.push(
      or(
        ilike(schema.datevBookings.text, term),
        ilike(schema.datevBookings.voucherField1, term),
        ilike(schema.datevBookings.account, term),
        ilike(schema.datevBookings.contraAccount, term),
      )!,
    );
  }
  // Dieselbe Ausnahme wie im Abgleich (reconciliation): Privat, Geldtransit, Vortrag und Accountable-Erlöse brauchen keinen Beleg
  const { kontenrahmen } = company;
  const openSql = datevOpenBooking(datevFields, kontenrahmen);
  // Belegfeld ohne Nummer: Solche Zeilen sind kein offener Punkt und zählen wie ein leeres Feld unter „ohne Belegnummer“ (#1355)
  const withoutNumberSql = datevFieldWithoutNumber(datevFields, kontenrahmen);
  // Eine Aufladung ohne Bezug ist weder ein offener Punkt noch erledigt, sondern eine eigene Gruppe (#1356). Das Merkmal
  // gilt nur bei leerem Belegfeld 1: Steht dort eine Belegnummer, ist die Zeile offen wie jede andere, bis ein Beleg sie
  // trägt, und keine Aufladung ohne Bezug (#1369).
  // Die Klammern sind nötig: Ohne sie bindet ein `not` davor nur an den ersten Teil und die Zeile fiele aus beiden Filtern.
  const aufladungSql = sql<boolean>`(${datevAufladung("datev_bookings.text")} and btrim(datev_bookings.voucher_field1) = '')`;
  if (filter.aufladung) conditions.push(aufladungSql);
  if (filter.unmatched) conditions.push(openSql, sql`not ${withoutNumberSql}`, sql`not ${aufladungSql}`);
  const auswahl = and(...conditions);
  const pageSize = 100;
  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: schema.datevBookings.id,
        row: schema.datevBookings.row,
        date: schema.datevBookings.date,
        amount: schema.datevBookings.amount,
        side: schema.datevBookings.side,
        account: schema.datevBookings.account,
        contraAccount: schema.datevBookings.contraAccount,
        buKey: schema.datevBookings.buKey,
        voucherField1: schema.datevBookings.voucherField1,
        text: schema.datevBookings.text,
        // Eine interne Kennung ist nichts, wozu ein Beleg fehlt; ein Belegfeld ohne Nummer ebenso wenig.
        // Eine Aufladung ohne Bezug ist weder gefunden noch ein offener Punkt, sondern ihre eigene Gruppe (#1356)
        matched: sql<boolean>`not ${openSql} and not ${aufladungSql}`,
        /** Aufladung eines Guthabens ohne Bezug auf die spätere Rechnung (#1356) */
        aufladung: aufladungSql,
        filename: schema.archiveFiles.filename,
      })
      .from(schema.datevBookings)
      .innerJoin(schema.archiveFiles, eq(schema.archiveFiles.id, schema.datevBookings.fileId))
      .where(and(jahr, auswahl))
      .orderBy(asc(schema.datevBookings.date), asc(schema.datevBookings.row))
      .limit(pageSize)
      .offset(filter.page * pageSize),
    db
      .select({
        n: auswahl ? sql<number>`count(*) filter (where ${auswahl})::int` : count(),
        hatAufladung: sql<boolean>`coalesce(bool_or(${aufladungSql}), false)`,
      })
      .from(schema.datevBookings)
      .where(jahr),
  ]);
  return { rows, total: total?.n ?? 0, hatAufladung: total?.hatAufladung ?? false, pageSize };
}

/**
 * Umsätze je Konto (beide Seiten jeder Buchung), wie im DATEV-Stapel, für ein Jahr oder mit `month` einen Monat.
 * Beträge brutto, wo Steuerautomatik greift.
 */
export async function accountTotals(year: number, month?: number) {
  const { from, to } = await periodBounds(year, month);
  const rows = await db.execute<{ account: string; debit: string; credit: string }>(sql`
    with sides as (
      select account, case when side = 'S' then amount else 0 end as debit, case when side = 'H' then amount else 0 end as credit
        from datev_bookings where date between ${from} and ${to}
      union all
      select contra_account, case when side = 'H' then amount else 0 end, case when side = 'S' then amount else 0 end
        from datev_bookings where date between ${from} and ${to}
    )
    select account, sum(debit) as debit, sum(credit) as credit from sides group by account
    order by length(account), account`);
  return [...rows].map((r) => ({ account: r.account, debit: Number(r.debit), credit: Number(r.credit) }));
}

/**
 * Erster und letzter Tag eines Wirtschaftsjahres oder eines Monats darin, JJJJ-MM-TT: Ein DATEV-Stapel umfasst ein
 * Wirtschaftsjahr (Kopf Feld 13 WJ-Beginn, DATEV Dok.-Nr. 1003221), Jahr ist das Kalenderjahr seines Endes (#2880)
 */
async function periodBounds(year: number, month?: number, company?: Awaited<ReturnType<typeof loadCompany>>) {
  const einstellung = wirtschaftsjahrEinstellung(company ?? (await loadCompany()));
  const { von, bis } = month === undefined ? bwaZeitraum("jahr", year, 1, einstellung) : bwaZeitraum("monat", year, month, einstellung);
  return { from: von, to: bis };
}

/** DATEV-Buchungen eines Jahres oder Monats, auf Wunsch nur die eines Kontos (als Konto oder Gegenkonto) */
export async function datevBookingsForPeriod(filter: { year: number; month?: number; account: string; unmatched: boolean; limit: number; offset?: number }) {
  const company = await loadCompany();
  const { from, to } = await periodBounds(filter.year, filter.month, company);
  const conditions: SQL[] = [gte(schema.datevBookings.date, from), lte(schema.datevBookings.date, to)];
  const account = filter.account.trim();
  if (account) conditions.push(or(eq(schema.datevBookings.account, account), eq(schema.datevBookings.contraAccount, account))!);
  // Dieselbe Ausnahme wie im Abgleich (reconciliation) und in listDatevBookings
  const { kontenrahmen } = company;
  const openSql = datevOpenBooking(datevFields, kontenrahmen);
  // Belegfeld ohne Nummer: zählt wie ein leeres Feld unter „ohne Belegnummer“, damit MCP dieselbe Einordnung nennt (#1355)
  const withoutNumberSql = datevFieldWithoutNumber(datevFields, kontenrahmen);
  if (filter.unmatched) conditions.push(sql`${schema.datevBookings.voucherField1} <> ''`, openSql, sql`not ${withoutNumberSql}`);
  const where = and(...conditions);
  const [rows, [total]] = await Promise.all([
    db
      .select({
        date: schema.datevBookings.date,
        amount: schema.datevBookings.amount,
        side: schema.datevBookings.side,
        account: schema.datevBookings.account,
        contraAccount: schema.datevBookings.contraAccount,
        buKey: schema.datevBookings.buKey,
        voucherField1: schema.datevBookings.voucherField1,
        text: schema.datevBookings.text,
        matched: sql<boolean>`not ${openSql}`,
        internalId: sql<boolean>`${datevInternalId("datev_bookings.voucher_field1")}`,
        withoutNumber: sql<boolean>`${withoutNumberSql}`,
      })
      .from(schema.datevBookings)
      .where(where)
      // Die Zeile ist nur je Stapel eindeutig; beim Blättern braucht auch der Gleichstand eine feste Reihenfolge
      .orderBy(asc(schema.datevBookings.date), asc(schema.datevBookings.row), asc(schema.datevBookings.fileId))
      .limit(filter.limit)
      .offset(filter.offset ?? 0),
    db.select({ n: count() }).from(schema.datevBookings).where(where),
  ]);
  return { total: total?.n ?? 0, rows };
}
