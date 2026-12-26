import {
  ACCOUNT_NAMES,
  ACCOUNTS,
  buchungsbetrag,
  ASSET_ACCOUNT_NAMES,
  istBankSachkonto,
  EXPENSE_CATEGORIES,
  LOHN_KONTO_NAMEN,
  mitGeldkontoName,
  pauschaleKontoNamen,
  PRIVATE_USE_ACCOUNT_NAMES,
  SACHENTNAHME_KONTO_NAMEN,
  STEUER_KONTO_NAMEN,
  DARLEHEN_KONTO_NAMEN,
  PRIVATENTNAHME,
  periodRange,
  type Kontenrahmen,
} from "@haben/core";
import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema } from "../../db/index.ts";
import { ownAccountName, ownAccountNames, refreshOwnAccountNames } from "../eigene-konten/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { loadGeldkontoNamen } from "./geldkonto-namen.ts";
import { bilanzBeginn } from "./ledger-zeitraum.ts";

/** Die Privatentnahme hat als Kategorie die Einzahl, ihr Konto heißt weiter „Privatentnahmen“ (#1975) */
const KATEGORIEN_MIT_KONTONAME = Object.entries(EXPENSE_CATEGORIES)
  .filter(([key]) => key !== PRIVATENTNAHME)
  .map(([, kategorie]) => kategorie);

const EXTRA_NAMES: Record<Kontenrahmen, Record<string, string>> = {
  SKR03: {
    [ACCOUNTS.SKR03.vorsteuer[1900]]: "Vorsteuer 19 %",
    [ACCOUNTS.SKR03.vorsteuer[1600]]: "Abziehbare Vorsteuer 16 %",
    [ACCOUNTS.SKR03.vorsteuer[700]]: "Vorsteuer 7 %",
    [ACCOUNTS.SKR03.vorsteuer[500]]: "Abziehbare Vorsteuer 5 %",
    [ACCOUNTS.SKR03.vorsteuer.custom]: "Abziehbare Vorsteuer",
    [ACCOUNTS.SKR03.vorsteuerRc]: "Abziehbare Vorsteuer nach § 13b UStG",
    [ACCOUNTS.SKR03.verbindlichkeiten]: "Verbindlichkeiten aus Lieferungen und Leistungen",
    [ACCOUNTS.SKR03.privateinlagen]: "Privateinlagen",
    [ACCOUNTS.SKR03.privatentnahmen]: "Privatentnahmen",
    [ACCOUNTS.SKR03.spenden]: "Zuwendungen, Spenden",
    [ACCOUNTS.SKR03.geldtransit]: "Geldtransit",
    [ACCOUNTS.SKR03.ustVorauszahlung]: "Umsatzsteuer-Vorauszahlungen",
    ...Object.fromEntries(KATEGORIEN_MIT_KONTONAME.map((c) => [c.SKR03, c.label])),
    ...ASSET_ACCOUNT_NAMES.SKR03,
    ...PRIVATE_USE_ACCOUNT_NAMES.SKR03,
    ...SACHENTNAHME_KONTO_NAMEN.SKR03,
    ...pauschaleKontoNamen("SKR03"),
    ...LOHN_KONTO_NAMEN.SKR03,
    ...STEUER_KONTO_NAMEN.SKR03,
    ...DARLEHEN_KONTO_NAMEN.SKR03,
  },
  SKR04: {
    [ACCOUNTS.SKR04.vorsteuer[1900]]: "Vorsteuer 19 %",
    [ACCOUNTS.SKR04.vorsteuer[1600]]: "Abziehbare Vorsteuer 16 %",
    [ACCOUNTS.SKR04.vorsteuer[700]]: "Vorsteuer 7 %",
    [ACCOUNTS.SKR04.vorsteuer[500]]: "Abziehbare Vorsteuer 5 %",
    [ACCOUNTS.SKR04.vorsteuer.custom]: "Abziehbare Vorsteuer",
    [ACCOUNTS.SKR04.vorsteuerRc]: "Abziehbare Vorsteuer nach § 13b UStG",
    [ACCOUNTS.SKR04.verbindlichkeiten]: "Verbindlichkeiten aus Lieferungen und Leistungen",
    [ACCOUNTS.SKR04.privateinlagen]: "Privateinlagen",
    [ACCOUNTS.SKR04.privatentnahmen]: "Privatentnahmen",
    [ACCOUNTS.SKR04.spenden]: "Zuwendungen, Spenden",
    [ACCOUNTS.SKR04.geldtransit]: "Geldtransit",
    [ACCOUNTS.SKR04.ustVorauszahlung]: "Umsatzsteuer-Vorauszahlungen",
    ...Object.fromEntries(KATEGORIEN_MIT_KONTONAME.map((c) => [c.SKR04, c.label])),
    ...ASSET_ACCOUNT_NAMES.SKR04,
    ...PRIVATE_USE_ACCOUNT_NAMES.SKR04,
    ...SACHENTNAHME_KONTO_NAMEN.SKR04,
    ...pauschaleKontoNamen("SKR04"),
    ...LOHN_KONTO_NAMEN.SKR04,
    ...STEUER_KONTO_NAMEN.SKR04,
    ...DARLEHEN_KONTO_NAMEN.SKR04,
  },
};

export function accountName(kontenrahmen: Kontenrahmen, account: string): string {
  const name = ACCOUNT_NAMES[kontenrahmen][account] ?? EXTRA_NAMES[kontenrahmen][account] ?? ownAccountName(kontenrahmen, account);
  // Ein eigenes Sachkonto eines Bankkontos (1201 …, #1853) heißt wie die Bank
  if (name === undefined && istBankSachkonto(kontenrahmen, account)) return ACCOUNT_NAMES[kontenrahmen][ACCOUNTS[kontenrahmen].bank] ?? "";
  return name ?? "";
}

/** Alle Konten mit Namen, die Haben kennt, z. B. als Hilfe beim Erfassen einer manuellen Buchung */
export function knownAccounts(kontenrahmen: Kontenrahmen): Record<string, string> {
  return { ...ownAccountNames(kontenrahmen), ...EXTRA_NAMES[kontenrahmen], ...ACCOUNT_NAMES[kontenrahmen] };
}

/**
 * Konten zur Auswahl bei der manuellen Buchung und in der Suche: knownAccounts und die Geldkonten aus „Bank“ mit ihrem
 * Namen (#3761), auch die eigenen Bank-Sachkonten
 */
export async function kontenZurAuswahl(kontenrahmen: Kontenrahmen): Promise<Record<string, string>> {
  return kontenMitGeldkonten(kontenrahmen, (await loadGeldkontoNamen())[kontenrahmen]);
}

/** Wie kontenZurAuswahl, mit schon gelesenen Namen */
export function kontenMitGeldkonten(kontenrahmen: Kontenrahmen, geldkonten: ReadonlyMap<string, string>): Record<string, string> {
  const benannt = [...geldkonten].map(([account, name]) => [account, mitGeldkontoName(accountName(kontenrahmen, account), name)] as const);
  return { ...knownAccounts(kontenrahmen), ...Object.fromEntries(benannt) };
}

/** Bezeichnung eines Geldkontos mit dem Namen aus „Bank“, für das Kontenblatt auch ohne Buchung (#3761) */
export async function geldkontoBezeichnung(kontenrahmen: Kontenrahmen, account: string): Promise<string | undefined> {
  const name = (await loadGeldkontoNamen())[kontenrahmen].get(account);
  return name === undefined ? undefined : mitGeldkontoName(accountName(kontenrahmen, account), name);
}

/**
 * Quellen von Verrechnungsbuchungen: je Zeile in document_settlements (Beleg, #786) und in invoice_settlements
 * (Rechnung mit Kundenkorrektur, #877) der Vorgang, auf den die Oberfläche verlinkt. Beide Tabellen tragen unter ihrer
 * id die Quelle der Buchung; ein Beleg und eine Rechnung schließen sich aus.
 */
async function verrechnungQuellen(ids: string[]): Promise<{
  belege: Map<string, string>;
  rechnungen: Map<string, string>;
}> {
  const belege = new Map<string, string>();
  const rechnungen = new Map<string, string>();
  if (ids.length === 0) return { belege, rechnungen };
  const rows = await db
    .select({ id: schema.documentSettlements.id, documentId: schema.documentSettlements.documentId })
    .from(schema.documentSettlements)
    .where(inArray(schema.documentSettlements.id, ids));
  for (const row of rows) belege.set(row.id, row.documentId);
  const rechnungszeilen = await db
    .select({ id: schema.invoiceSettlements.id, invoiceId: schema.invoiceSettlements.invoiceId })
    .from(schema.invoiceSettlements)
    .where(inArray(schema.invoiceSettlements.id, ids));
  for (const row of rechnungszeilen) rechnungen.set(row.id, row.invoiceId);
  return { belege, rechnungen };
}

/** Umsatz je Bankzuordnung: Quelle einer Buchung mit Herkunft „Bank“ ist ihre Zeile in allocations (#1855) */
async function zuordnungsUmsaetze(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: schema.allocations.id, transactionId: schema.allocations.transactionId })
    .from(schema.allocations)
    .where(inArray(schema.allocations.id, ids));
  return new Map(rows.map((r) => [r.id, r.transactionId]));
}

/**
 * Übernommene Buchung und ihr Beleg im Archiv (#2651): Quelle einer Buchung mit Herkunft „Import“ ist ihre Zeile in
 * external_imports; deren `beleg` nennt den `invoice`-Eintrag derselben Quelle, und der trägt den Archivbeleg.
 */
function importBelegVerweis() {
  const buchung = alias(schema.externalImports, "import_buchung");
  const beleg = alias(schema.externalImports, "import_beleg");
  const verweis = and(
    eq(buchung.kind, "journal"),
    eq(beleg.source, buchung.source),
    eq(beleg.kind, "invoice"),
    eq(beleg.externalId, sql`${buchung.payload}->>'beleg'`),
  );
  return { buchung, beleg, verweis };
}

/** Archivbeleg je Zeile in external_imports, für Buchungen mit Herkunft „Import“ */
async function importArchivbelege(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { buchung, beleg, verweis } = importBelegVerweis();
  const rows = await db.select({ id: buchung.id, voucherId: beleg.voucherId }).from(buchung).innerJoin(beleg, verweis).where(inArray(buchung.id, ids));
  return new Map(rows.flatMap((r) => (r.voucherId ? [[r.id, r.voucherId] as const] : [])));
}

/**
 * Vorgänge hinter Buchungen, auf die Journal und Kontenblatt verlinken (vorgangZurHerkunft): bei einer Verrechnung
 * Beleg bzw. Rechnung (#786, #877) statt der Bank, bei einer Bankzuordnung ihr Umsatz (#1855), bei einer übernommenen
 * Buchung mit Verweis ihr Beleg im Archiv (#2651).
 */
export async function herkunftVerweise(entries: { sourceType: string; sourceId: string }[]) {
  const ids = (type: string) => [...new Set(entries.flatMap((e) => (e.sourceType === type ? [e.sourceId] : [])))];
  const [{ belege, rechnungen }, umsaetze, archivbelege] = await Promise.all([
    verrechnungQuellen(ids("verrechnung")),
    zuordnungsUmsaetze(ids("allocation")),
    importArchivbelege(ids("import")),
  ]);
  return (e: { sourceType: string; sourceId: string }) => ({
    documentId: (e.sourceType === "verrechnung" && belege.get(e.sourceId)) || null,
    invoiceId: (e.sourceType === "verrechnung" && rechnungen.get(e.sourceId)) || null,
    transactionId: (e.sourceType === "allocation" && umsaetze.get(e.sourceId)) || null,
    voucherId: (e.sourceType === "import" && archivbelege.get(e.sourceId)) || null,
  });
}

/** Verweis auf eine Buchung im Journal: Rückweg von Rechnung, Beleg und Bankumsatz zur Buchung (#1855) */
export type BuchungVerweis = { id: string; date: string; reversal: boolean };

/**
 * Buchungen zu Quellen, je sourceId in der Reihenfolge des Journals (Tag, dann Anlage). Gegenbuchungen, etwa der Storno
 * eines Belegs oder die Aufhebung einer Zuordnung, sind gekennzeichnet.
 */
export async function buchungenZu(sourceTypes: JournalSourceType[], sourceIds: string[]): Promise<Map<string, BuchungVerweis[]>> {
  const result = new Map<string, BuchungVerweis[]>();
  if (sourceIds.length === 0) return result;
  const e = schema.journalEntries;
  const rows = await db
    .select({ id: e.id, date: e.date, sourceId: e.sourceId, reversesId: e.reversesId })
    .from(e)
    .where(and(inArray(e.sourceType, sourceTypes), inArray(e.sourceId, sourceIds)))
    .orderBy(asc(e.date), asc(e.createdAt));
  for (const r of rows) result.set(r.sourceId, [...(result.get(r.sourceId) ?? []), { id: r.id, date: r.date, reversal: r.reversesId !== null }]);
  return result;
}

type JournalSourceType = (typeof schema.journalEntries.$inferSelect)["sourceType"];

/** Rückweg vom Archivbeleg zu den übernommenen Buchungen, die auf ihn verweisen (#2651), in der Reihenfolge des Journals */
export async function buchungenZumArchivbeleg(voucherId: string): Promise<BuchungVerweis[]> {
  const e = schema.journalEntries;
  const { buchung, beleg, verweis } = importBelegVerweis();
  const rows = await db
    .select({ id: e.id, date: e.date, reversesId: e.reversesId })
    .from(buchung)
    .innerJoin(beleg, verweis)
    .innerJoin(e, and(eq(e.sourceType, "import"), eq(e.sourceId, buchung.id)))
    .where(eq(beleg.voucherId, voucherId))
    .orderBy(asc(e.date), asc(e.createdAt));
  return rows.map((r) => ({ id: r.id, date: r.date, reversal: r.reversesId !== null }));
}

/** Buchungen eines Monats mit ihren Zeilen, nur lesend */
export async function loadJournal(year: number, month: number) {
  await refreshOwnAccountNames();
  // Ein Monat im Kalender, wie ihn die Seite Buchungen wählt; unabhängig vom Wirtschaftsjahr
  const { start, end } = periodRange({ year, month });
  const entries = await db
    .select()
    .from(schema.journalEntries)
    .where(and(gte(schema.journalEntries.date, start), lt(schema.journalEntries.date, end)))
    .orderBy(desc(schema.journalEntries.date), desc(schema.journalEntries.createdAt));
  const lines = entries.length
    ? await db
        .select()
        .from(schema.journalLines)
        .where(
          inArray(
            schema.journalLines.entryId,
            entries.map((e) => e.id),
          ),
        )
        .orderBy(asc(schema.journalLines.credit), asc(schema.journalLines.account))
    : [];
  // Stornierte Buchungen: Gegenbuchungen dürfen in einem anderen Monat stehen
  const reversedIds = entries.length
    ? new Set(
        (
          await db
            .select({ id: schema.journalEntries.reversesId })
            .from(schema.journalEntries)
            .where(
              inArray(
                schema.journalEntries.reversesId,
                entries.map((e) => e.id),
              ),
            )
        ).map((r) => r.id),
      )
    : new Set<string | null>();
  const [herkunft, geldkonten] = await Promise.all([herkunftVerweise(entries), loadGeldkontoNamen()]);
  return entries.map((entry) => {
    const zeilen = lines.filter((l) => l.entryId === entry.id);
    return {
      id: entry.id,
      date: entry.date,
      description: entry.description,
      sourceType: entry.sourceType,
      sourceId: entry.sourceId,
      // Beleg oder Rechnung einer Verrechnung, Umsatz einer Bankzuordnung, Archivbeleg einer übernommenen Buchung
      ...herkunft(entry),
      reversal: entry.reversesId !== null,
      reversed: reversedIds.has(entry.id),
      betrag: buchungsbetrag(entry.kontenrahmen, zeilen),
      lines: zeilen.map((l) => ({ ...l, name: mitGeldkontoName(accountName(entry.kontenrahmen, l.account), geldkonten[entry.kontenrahmen].get(l.account)) })),
    };
  });
}

/**
 * Saldo des Geldtransitkontos (1360 bzw. 1460), Soll − Haben: über alle Jahre, nach dem Wechsel von der EÜR zur Bilanz ab
 * deren erstem Tag (#3663). Ungleich 0 heißt: zu einem Übertrag zwischen eigenen Konten (oder zur Auszahlung eines
 * Zahlungsdienstleisters) fehlt die Gegenseite. `bis`: Stand am Ende dieses Tages.
 */
export async function transitBalance(bis?: string): Promise<number> {
  const staende = await transitStaende();
  return staende.findLast((stand) => !bis || stand.tag <= bis)?.saldo ?? 0;
}

/** Stand des Geldtransits nach jedem Tag mit einer Buchung darauf, mit dem Konto im Kontenrahmen dieses Tags */
async function transitStaende(): Promise<{ tag: string; saldo: number; konto: string }[]> {
  const beginn = bilanzBeginn(await loadCompany());
  const { date, kontenrahmen } = schema.journalEntries;
  const { account, debit, credit } = schema.journalLines;
  const rows = await db
    .select({ tag: date, saldo: sql<string>`sum(sum(${debit} - ${credit})) over (order by ${date})`, konto: sql<string>`max(${account})` })
    .from(schema.journalLines)
    .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.entryId))
    .where(
      and(
        sql`((${kontenrahmen} = 'SKR03' and ${account} = ${ACCOUNTS.SKR03.geldtransit}) or (${kontenrahmen} = 'SKR04' and ${account} = ${ACCOUNTS.SKR04.geldtransit}))`,
        beginn ? gte(date, beginn) : undefined,
      ),
    )
    .groupBy(date)
    .orderBy(asc(date));
  return rows.map(({ tag, saldo, konto }) => ({ tag, saldo: Number(saldo), konto }));
}

/**
 * Was am Ende von `bis` im Geldtransit steht; null, wenn nichts oder sobald das Konto danach einmal ausgeglichen war: Ein
 * Übertrag am Monatsletzten, der erst im Folgemonat ankommt, fehlt nicht (#4061). Überlappen sich Überträge, wird das Konto
 * nie null, und der Saldo sagt nicht, ob einer fehlt.
 */
export async function transitOffenAm(bis: string): Promise<{ saldo: number; konto: string } | null> {
  const staende = await transitStaende();
  if (staende.some((stand) => stand.tag > bis && stand.saldo === 0)) return null;
  const letzter = staende.findLast((stand) => stand.tag <= bis);
  return letzter && letzter.saldo !== 0 ? letzter : null;
}
