import {
  ACCOUNTS,
  carryForward,
  resolveOwnAccount,
  gewinnermittlungImJahr,
  einzelunternehmerVortrag,
  isEinzelunternehmen,
  type Cents,
  type KontenblattZeile,
  type Kontenrahmen,
  type SaldenZeile,
  zeilenFuersJournal,
} from "@haben/core";
import { and, asc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { loadCompany, type Company } from "../stammdaten/index.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { loadOwnAccountParents, refreshOwnAccountNames } from "../eigene-konten/index.ts";
import { openingAfter } from "./eroeffnung.ts";
import { accountName, herkunftVerweise } from "./journal.ts";
import { UserError } from "../../errors.ts";
import { BOOKS, type Books, type Posting } from "./ledger-typen.ts";

/*
 * Hauptbuch: einzige Stelle, die ins Journal schreibt (post), dazu Saldenliste und Kontenblatt.
 * Ein Test (ledger-writer.test.ts) stellt sicher, dass keine andere Datei journal_entries oder journal_lines beschreibt.
 */

export class LedgerError extends UserError {}

export type { Books, Posting } from "./ledger-typen.ts";

/** Firmendaten für Buchungen, gelesen in der buchenden Transaktion */
export async function openBooks(tx: Tx): Promise<Company> {
  return loadCompany(tx);
}

/**
 * Warum sich an diesem Tag nichts buchen lässt; null = es geht. Dieselben Regeln prüft post() vor jeder Buchung; wer einen
 * Buchungstag wählt (Belege mit § 13b, #2137), weicht damit vorher auf einen anderen aus, statt am Fehler zu scheitern.
 */
export async function datumGesperrt(q: Db | Tx, books: Pick<Books, "kontenrahmen">, date: string): Promise<string | null> {
  // Abgeschlossene Jahre nehmen nichts mehr an; die Datenbank prüft dasselbe noch einmal (drizzle/0098)
  const year = Number(date.slice(0, 4));
  const [closed] = await q.select({ year: schema.yearClosings.year }).from(schema.yearClosings).where(eq(schema.yearClosings.year, year));
  if (closed) return `Das Jahr ${year} ist abgeschlossen; Buchungen mit Datum darin sind nicht mehr möglich.`;
  // Ein Jahr hat genau einen Kontenrahmen. Nach einem Wechsel zum Jahreswechsel stünde eine Buchung ins Vorjahr
  // (Storno einer Zuordnung, rückdatierte Rechnung) sonst mit Kontonummern des neuen Rahmens zwischen denen des alten.
  const [other] = await q
    .select({ kontenrahmen: schema.journalEntries.kontenrahmen })
    .from(schema.journalEntries)
    .where(
      and(
        gte(schema.journalEntries.date, `${year}-01-01`),
        lt(schema.journalEntries.date, `${year + 1}-01-01`),
        ne(schema.journalEntries.kontenrahmen, books.kontenrahmen),
      ),
    )
    .limit(1);
  if (other) {
    return `Das Jahr ${year} ist im Kontenrahmen ${other.kontenrahmen} gebucht, eingestellt ist jetzt ${books.kontenrahmen}. In dieses Jahr lässt sich nach dem Wechsel nichts mehr buchen.`;
  }
  // Mit einer Eröffnung beginnen die Bücher; davor gebucht, zählten die übernommenen Salden doppelt
  const opening = await openingAfter(q, date);
  if (opening) {
    return `Die Bücher beginnen am ${opening.slice(8, 10)}.${opening.slice(5, 7)}.${opening.slice(0, 4)} mit der Eröffnung; davor lässt sich nichts buchen.`;
  }
  return null;
}

/**
 * Bucht und schreibt fest: Buchung anlegen, Zeilen anlegen, sperren. Beim Sperren prüft die Datenbank Soll = Haben und
 * setzt das Siegel (drizzle/0058, 0063); eine Buchung, die bis zum Commit nicht gesperrt ist, lehnt sie ab (0065).
 *
 * `books` sind die Firmendaten, nach denen die Zeilen berechnet wurden. Nach dem Einfügen hält die Transaktion die Sperre
 * der Hash-Kette, Firmendaten ändern sich bis zum Commit nicht mehr (0065). Weichen sie dann von `books` ab, hat sie jemand
 * dazwischen geändert, und die Buchung wird abgelehnt statt mit veralteten Einstellungen festgeschrieben.
 */
export async function post(tx: Tx, books: Books, posting: Posting): Promise<string> {
  // Vorab mit verständlicher Meldung; ein abgeschlossenes Jahr lehnte sonst schon der Trigger beim Einfügen ab (0098)
  const vorab = await datumGesperrt(tx, books, posting.date);
  if (vorab) throw new LedgerError(vorab);
  const [ursprung] = posting.reversesId
    ? await tx
        .select({ date: schema.journalEntries.date, gbrPartnerNumber: schema.journalEntries.gbrPartnerNumber })
        .from(schema.journalEntries)
        .where(eq(schema.journalEntries.id, posting.reversesId))
    : [];
  const [entry] = await tx
    .insert(schema.journalEntries)
    .values({
      date: posting.date,
      description: posting.description,
      sourceType: posting.sourceType,
      sourceId: posting.sourceId,
      kontenrahmen: books.kontenrahmen,
      reversesId: posting.reversesId ?? null,
      gbrPartnerNumber: ursprung ? ursprung.gbrPartnerNumber : (posting.gbrPartnerNumber ?? null),
    })
    .returning({ id: schema.journalEntries.id });
  const current = await loadCompany(tx);
  if (
    BOOKS.some((feld) => current[feld] !== books[feld]) ||
    current.bilanzAbJahr !== (books.bilanzAbJahr ?? null) ||
    current.bilanzEinstieg !== (books.bilanzEinstieg ?? null)
  ) {
    throw new LedgerError("Kontenrahmen, Rechtsform, Gewinnermittlung, Versteuerung oder Kleinunternehmer wurden gerade geändert. Bitte noch einmal buchen.");
  }
  // Noch einmal unter der Sperre der Hash-Kette, die das Einfügen genommen hat: Erst jetzt sieht die Prüfung eine Eröffnung
  // oder Buchung, die eine andere Transaktion inzwischen festgeschrieben hat
  const hindernis = await datumGesperrt(tx, books, posting.date);
  if (hindernis) throw new LedgerError(hindernis);
  // Zeilen ohne Betrag fallen weg, außer sie tragen eine Bemessungsgrundlage (Anteil ohne Steuer bei Ist, #542)
  // Konten nach dem Buchungsjahr (#2043, docs/adr/kontenrahmen-ausgaben.md): Die Module kontieren mit den Konten der
  // neuesten DATEV-Ausgabe, ins Journal kommen die, die im Buchungsjahr galten. Eine Gegenbuchung im Jahr ihrer
  // Ursprungsbuchung spiegelt deren Konten; sie übergibt dafür die Zeilen, wie sie im Journal stehen, nicht neu gerechnete.
  const kontiert = zeilenFuersJournal(books.kontenrahmen, {
    jahr: Number(posting.date.slice(0, 4)),
    herkunft: posting.sourceType,
    ursprungsjahr: ursprung ? Number(ursprung.date.slice(0, 4)) : null,
    zeilen: posting.lines,
  });
  const lines = kontiert.filter((line) => line.debit !== 0 || line.credit !== 0 || (line.basis ?? 0) !== 0);
  if (lines.length > 0) await tx.insert(schema.journalLines).values(lines.map((line) => ({ entryId: entry!.id, ...line })));
  await tx.update(schema.journalEntries).set({ lockedAt: new Date() }).where(eq(schema.journalEntries.id, entry!.id));
  return entry!.id;
}

/** Zeitraum mit Beginn (einschließlich) und Ende (ausschließlich), beide JJJJ-MM-TT, innerhalb eines Jahres */
export interface LedgerRange {
  from: string;
  to: string;
}

const yearStart = (date: string) => `${date.slice(0, 4)}-01-01`;

/** Eröffnungsbuchungen (Saldenvorträge aus der Vorbuchhaltung) zählen zur Eröffnung, nicht zu den Bewegungen */
const OPENING_SOURCE = "eroeffnung" as const;

/**
 * Saldenvorträge aus allen Vorjahren zum Jahresbeginn, nur für GmbH und UG: Sie bilanzieren, Bestandskonten laufen weiter
 * und das Ergebnis steht als Gewinn- oder Verlustvortrag im Eigenkapital (carryForward in @haben/core). Im
 * Einzelunternehmen mit EÜR beginnt jedes Jahr bei null wie bisher. Vorgetragen wird im Kontenrahmen der Firmendaten;
 * Vorjahre in einem anderen Kontenrahmen bleiben außen vor, ihre Kontonummern bedeuten etwas anderes.
 */
async function openingBalances(start: string, q: Db | Tx = db): Promise<{ kontenrahmen: Kontenrahmen; balances: Map<string, Cents> }> {
  const company = await loadCompany(q);
  if (gewinnermittlungImJahr(company, Number(start.slice(0, 4))) !== "bilanz") return { kontenrahmen: company.kontenrahmen, balances: new Map() };
  const e = schema.journalEntries;
  const l = schema.journalLines;
  const rows = await q
    .select({ account: l.account, saldo: sql<string>`sum(${l.debit} - ${l.credit})` })
    .from(l)
    .innerJoin(e, eq(l.entryId, e.id))
    .where(
      and(
        lt(e.date, start),
        eq(e.kontenrahmen, company.kontenrahmen),
        company.bilanzAbJahr !== null ? gte(e.date, `${company.bilanzAbJahr}-01-01`) : undefined,
      ),
    )
    .groupBy(l.account);
  return {
    kontenrahmen: company.kontenrahmen,
    balances: (isEinzelunternehmen(company.rechtsform) ? einzelunternehmerVortrag : carryForward)(
      company.kontenrahmen,
      rows.map((r) => ({ account: r.account, saldo: Number(r.saldo) })),
    ),
  };
}

/**
 * Saldenliste: jedes im Jahr bebuchte Konto mit Eröffnung ab Jahresbeginn, Soll, Haben und Saldo.
 *
 * Mit `aufgeloest` liegt ein eigenes Sachkonto (#270) auf dem Konto seiner Elternkategorie, zusammen mit dessen Buchungen: für
 * E-Bilanz, HGB und Körperschaftsteuer, die nach Kontonummer rechnen. Ohne steht es mit eigener Nummer und eigenem Namen darin.
 */
export async function saldenliste(range: LedgerRange, optionen: { aufgeloest?: boolean } = {}, q: Db | Tx = db): Promise<SaldenZeile[]> {
  const rows = await saldenlisteRoh(range, q);
  if (!optionen.aufgeloest) return rows;
  const eigene = { SKR03: await loadOwnAccountParents("SKR03", q), SKR04: await loadOwnAccountParents("SKR04", q) };
  if (eigene.SKR03.size === 0 && eigene.SKR04.size === 0) return rows;
  const summen = new Map<string, SaldenZeile>();
  for (const r of rows) {
    const account = resolveOwnAccount(r.kontenrahmen, r.account, eigene[r.kontenrahmen]);
    const key = `${r.kontenrahmen}:${account}`;
    const vorhanden = summen.get(key);
    if (!vorhanden) {
      summen.set(key, { ...r, account, name: accountName(r.kontenrahmen, account) });
      continue;
    }
    for (const feld of ["eroeffnung", "vortrag", "soll", "haben", "sollJahr", "habenJahr", "saldo"] as const) vorhanden[feld] += r[feld];
  }
  return [...summen.values()].sort((a, b) => a.account.localeCompare(b.account));
}

async function saldenlisteRoh({ from, to }: LedgerRange, q: Db | Tx): Promise<SaldenZeile[]> {
  await refreshOwnAccountNames(q);
  const e = schema.journalEntries;
  const l = schema.journalLines;
  // Generalumkehr (#2582): Die gespeicherte Gegenbuchung tauscht die Seiten. In den Verkehrszahlen mindert sie die Ursprungsseite.
  const sollUmsatz = sql`case when ${e.reversesId} is null then ${l.debit} else -${l.credit} end`;
  const habenUmsatz = sql`case when ${e.reversesId} is null then ${l.credit} else -${l.debit} end`;
  const rows = await q
    .select({
      kontenrahmen: e.kontenrahmen,
      account: l.account,
      bewegung: sql<boolean>`bool_or(${e.date} >= ${from} and ${e.sourceType} <> ${OPENING_SOURCE} and (${l.debit} <> 0 or ${l.credit} <> 0))`,
      eroeffnung: sql<string>`coalesce(sum(${l.debit} - ${l.credit}) filter (where ${e.date} < ${from} or ${e.sourceType} = ${OPENING_SOURCE}), 0)`,
      soll: sql<string>`coalesce(sum(${sollUmsatz}) filter (where ${e.date} >= ${from} and ${e.sourceType} <> ${OPENING_SOURCE}), 0)`,
      haben: sql<string>`coalesce(sum(${habenUmsatz}) filter (where ${e.date} >= ${from} and ${e.sourceType} <> ${OPENING_SOURCE}), 0)`,
      eb: sql<string>`coalesce(sum(${l.debit} - ${l.credit}) filter (where ${e.sourceType} = ${OPENING_SOURCE}), 0)`,
      sollJahr: sql<string>`coalesce(sum(${sollUmsatz}) filter (where ${e.sourceType} <> ${OPENING_SOURCE}), 0)`,
      habenJahr: sql<string>`coalesce(sum(${habenUmsatz}) filter (where ${e.sourceType} <> ${OPENING_SOURCE}), 0)`,
    })
    .from(l)
    .innerJoin(e, eq(l.entryId, e.id))
    .where(and(gte(e.date, yearStart(from)), lt(e.date, to)))
    .groupBy(e.kontenrahmen, l.account)
    .orderBy(asc(l.account));
  const vortrag = await openingBalances(yearStart(from), q);
  // Konten, die nur einen Vortrag haben und im Jahr nicht bebucht sind, stehen trotzdem in der Liste
  const booked = new Set(rows.filter((r) => r.kontenrahmen === vortrag.kontenrahmen).map((r) => r.account));
  const ohneBewegung = { bewegung: false, eroeffnung: "0", soll: "0", haben: "0", eb: "0", sollJahr: "0", habenJahr: "0" };
  const carriedOnly = [...vortrag.balances.keys()]
    .filter((account) => !booked.has(account))
    .map((account) => ({ account, kontenrahmen: vortrag.kontenrahmen, ...ohneBewegung }));
  return [...rows, ...carriedOnly]
    .sort((a, b) => a.account.localeCompare(b.account))
    .flatMap((r) => {
      const carried = r.kontenrahmen === vortrag.kontenrahmen ? (vortrag.balances.get(r.account) ?? 0) : 0;
      const eroeffnung = Number(r.eroeffnung) + carried;
      if (!r.bewegung && eroeffnung === 0) return [];
      const soll = Number(r.soll);
      const haben = Number(r.haben);
      return {
        kontenrahmen: r.kontenrahmen as Kontenrahmen,
        account: r.account,
        name: accountName(r.kontenrahmen as Kontenrahmen, r.account),
        eroeffnung,
        vortrag: carried + Number(r.eb),
        soll,
        haben,
        sollJahr: Number(r.sollJahr),
        habenJahr: Number(r.habenJahr),
        saldo: eroeffnung + soll - haben,
      };
    });
}

/**
 * Übernahmen im Jahr: Salden der Buchungen ohne Herkunft „Eröffnung“, die gegen 9000 Saldenvorträge buchen, etwa offene
 * Posten aus dem Umzug oder die Eröffnung einer übernommenen Anlage. Sie gehören zum Stand am 1. Januar wie die
 * Eröffnungsbuchung (docs/gmbh-abschluss.md, „Saldenvortrag und Eröffnung“).
 */
export async function uebernahmen(year: number, kontenrahmen: Kontenrahmen): Promise<{ account: string; saldo: Cents }[]> {
  const e = schema.journalEntries;
  const l = schema.journalLines;
  const vortrag = ACCOUNTS[kontenrahmen].saldenvortrag;
  const rows = await db
    .select({ account: l.account, saldo: sql<string>`sum(${l.debit} - ${l.credit})` })
    .from(l)
    .innerJoin(e, eq(l.entryId, e.id))
    .where(
      and(
        gte(e.date, `${year}-01-01`),
        lt(e.date, `${year + 1}-01-01`),
        eq(e.kontenrahmen, kontenrahmen),
        ne(e.sourceType, OPENING_SOURCE),
        sql`exists (select 1 from ${l} v where v.entry_id = ${e.id} and v.account = ${vortrag})`,
      ),
    )
    .groupBy(l.account);
  return rows.map((r) => ({ account: r.account, saldo: Number(r.saldo) })).filter((r) => r.saldo !== 0);
}

type Herkunft = ReturnType<Awaited<ReturnType<typeof herkunftVerweise>>>;

export interface Kontenblatt {
  account: string;
  name: string;
  kontenrahmen: Kontenrahmen | null;
  eroeffnung: Cents;
  /** Mit den Vorgängen hinter der Herkunft wie im Journal (herkunftVerweise) */
  zeilen: (KontenblattZeile & Herkunft & { entryId: string; sourceType: string; sourceId: string; reversal: boolean })[];
  soll: Cents;
  haben: Cents;
  saldo: Cents;
}

/** Alle Buchungen auf einem Konto im Zeitraum mit Gegenkonten und laufendem Saldo */
export async function kontenblatt(account: string, { from, to }: LedgerRange): Promise<Kontenblatt> {
  await refreshOwnAccountNames();
  const e = schema.journalEntries;
  const l = schema.journalLines;
  const [opening] = await db
    .select({ saldo: sql<string>`coalesce(sum(${l.debit} - ${l.credit}), 0)` })
    .from(l)
    .innerJoin(e, eq(l.entryId, e.id))
    .where(and(eq(l.account, account), gte(e.date, yearStart(from)), sql`(${e.date} < ${from} or ${e.sourceType} = ${OPENING_SOURCE})`));
  const lines = await db
    .select({
      entryId: e.id,
      date: e.date,
      description: e.description,
      sourceType: e.sourceType,
      sourceId: e.sourceId,
      reversesId: e.reversesId,
      kontenrahmen: e.kontenrahmen,
      debit: l.debit,
      credit: l.credit,
    })
    .from(l)
    .innerJoin(e, eq(l.entryId, e.id))
    .where(and(eq(l.account, account), gte(e.date, from), lt(e.date, to), ne(e.sourceType, OPENING_SOURCE)))
    .orderBy(asc(e.date), asc(e.createdAt), asc(l.id));
  const others = lines.length
    ? await db
        .select({ entryId: l.entryId, account: l.account })
        .from(l)
        .where(inArray(l.entryId, [...new Set(lines.map((x) => x.entryId))]))
    : [];

  // Die Herkunft führt auf dem Kontenblatt genauso auf Beleg, Rechnung oder Umsatz wie im Journal
  const herkunft = await herkunftVerweise(lines);

  const vortrag = await openingBalances(yearStart(from));
  const eroeffnung = Number(opening?.saldo ?? 0) + (vortrag.balances.get(account) ?? 0);
  let saldo = eroeffnung;
  const zeilen = lines.map((x) => {
    saldo += x.debit - x.credit;
    return {
      entryId: x.entryId,
      sourceType: x.sourceType,
      sourceId: x.sourceId,
      reversal: x.reversesId !== null,
      ...herkunft(x),
      date: x.date,
      description: x.description,
      gegenkonten: [...new Set(others.filter((o) => o.entryId === x.entryId && o.account !== account).map((o) => o.account))],
      soll: x.debit,
      haben: x.credit,
      saldo,
    };
  });
  const kontenrahmen = (lines[0]?.kontenrahmen as Kontenrahmen | undefined) ?? (vortrag.balances.has(account) ? vortrag.kontenrahmen : null);
  return {
    account,
    name: kontenrahmen ? accountName(kontenrahmen, account) : "",
    kontenrahmen,
    eroeffnung,
    zeilen,
    soll: zeilen.reduce((sum, z) => sum + z.soll, 0),
    haben: zeilen.reduce((sum, z) => sum + z.haben, 0),
    saldo,
  };
}

/** Zeitraum als Text: das ganze Jahr, ein Quartal (q1–q4) oder ein Monat (m1–m12) */
export const ledgerPeriodSchema = z
  .string()
  .regex(/^(jahr|q[1-4]|m([1-9]|1[0-2]))$/)
  .default("jahr");

/**
 * Zeitraum von–bis, beide Tage eingeschlossen, innerhalb eines Jahres: das Kontenblatt für genau den Zeitraum einer Zeile
 * der BWA (#1380). Die Eröffnung des Kontenblatts zählt ab Jahresbeginn, deshalb nicht über den Jahreswechsel.
 */
export const ledgerVonBisSchema = z
  .object({ von: z.iso.date(), bis: z.iso.date() })
  .refine((r) => r.von <= r.bis, "Der Zeitraum endet vor seinem Beginn")
  .refine((r) => r.von.slice(0, 4) === r.bis.slice(0, 4), "Von und bis liegen im selben Jahr");

export function ledgerRangeVonBis({ von, bis }: { von: string; bis: string }): LedgerRange {
  return { from: von, to: new Date(Date.parse(`${bis}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) };
}

/** Zeitraum aus Jahr und optional Monat oder Quartal */
export function ledgerRange(year: number, period?: string): LedgerRange {
  const pad = (n: number) => String(n).padStart(2, "0");
  const month = /^m(\d{1,2})$/.exec(period ?? "");
  const quarter = /^q([1-4])$/.exec(period ?? "");
  if (month && Number(month[1]) >= 1 && Number(month[1]) <= 12) {
    const m = Number(month[1]);
    return { from: `${year}-${pad(m)}-01`, to: m === 12 ? `${year + 1}-01-01` : `${year}-${pad(m + 1)}-01` };
  }
  if (quarter) {
    const q = Number(quarter[1]);
    return { from: `${year}-${pad(q * 3 - 2)}-01`, to: q === 4 ? `${year + 1}-01-01` : `${year}-${pad(q * 3 + 1)}-01` };
  }
  return { from: `${year}-01-01`, to: `${year + 1}-01-01` };
}
