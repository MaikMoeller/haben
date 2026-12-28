import { and, asc, eq, isNotNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { formatDate } from "../../../lib/format.ts";
import { withActor } from "../../db/actor.ts";
import { bankOpenAmountSql } from "../../db/bank-open.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { today } from "../../today.ts";
import type { AbrufKonto } from "../abrufprotokoll/index.ts";
import { abrufbaresKonto } from "./abruf-bindung.ts";
import { BankError } from "./bank-error.ts";
import { nichtPrivat } from "./privat-kennzeichnung.ts";
import { verwaisteVormerkungenLoeschen } from "./vormerkungen.ts";

/**
 * Bankkonto stilllegen (#2899). Ein Konto, das bei der Bank aufgelöst ist, bekommt seinen letzten Tag. Anders als ein
 * ausgeschlossenes Konto (konto-ausschliessen.ts) gehört es zur Firma: Seine Umsätze bleiben in Liste, Journal, Auswertungen
 * und Archiv. Es wird nur nicht mehr abgerufen, zeigt keinen Status und zählt nicht mehr als lückenhaft. Erlaubt, sobald
 * kein Umsatz mehr offen ist und der Tag nicht vor dem letzten Umsatz liegt; nach dem Tag nimmt das Konto keinen Umsatz mehr
 * an (Trigger in 0517, der auch einen gleichzeitigen Import abfängt). Der Schritt steht im Änderungsprotokoll von bank_accounts.
 */

export const closeAccountSchema = z.object({ id: z.uuid(), closedOn: z.iso.date("Datum ungültig") });

/** Offene Umsätze und letzter Umsatz des Kontos; „offen“ wie in der Kontenliste und der Vorprüfung */
async function stand(q: Pick<typeof db, "select">, accountId: string) {
  const t = schema.bankTransactions;
  const [row] = await q
    .select({
      offen: sql<number>`count(*) filter (where ${and(sql`${bankOpenAmountSql} <> 0`, nichtPrivat())})::int`,
      letzterUmsatz: sql<string | null>`max(${t.bookingDate})::text`,
    })
    .from(t)
    .where(eq(t.bankAccountId, accountId));
  return { offen: row?.offen ?? 0, letzterUmsatz: row?.letzterUmsatz ?? null };
}

const offenText = (offen: number) =>
  `${offen === 1 ? "1 Umsatz dieses Kontos ist" : `${offen} Umsätze dieses Kontos sind`} noch offen. Ordne ${offen === 1 ? "ihn" : "sie"} zu, dann lässt sich das Konto stilllegen.`;

/** Für den Dialog: was gegen das Stilllegen spricht (null, wenn es geht) und der letzte Umsatz als frühester Tag */
export async function closeState(accountId: string): Promise<{ blocker: string | null; lastBookingDate: string | null }> {
  const { offen, letzterUmsatz } = await stand(db, accountId);
  return { blocker: offen > 0 ? offenText(offen) : null, lastBookingDate: letzterUmsatz };
}

async function gesperrt(tx: Tx, accountId: string) {
  const [account] = await tx.select().from(schema.bankAccounts).where(eq(schema.bankAccounts.id, accountId)).for("update");
  if (!account) throw new BankError("Konto nicht gefunden.");
  return account;
}

/** Legt ein Konto zum letzten Tag `closedOn` still */
export async function closeAccount(actor: string, input: z.input<typeof closeAccountSchema>): Promise<void> {
  const { id, closedOn } = closeAccountSchema.parse(input);
  await withActor(actor, async (tx) => {
    const account = await gesperrt(tx, id);
    if (account.excludedAt) throw new BankError(`${account.name} ist ausgeschlossen und lässt sich nicht stilllegen.`);
    if (account.closedOn) throw new BankError(`${account.name} ist schon stillgelegt.`);
    if (closedOn > today()) throw new BankError("Das Datum liegt in der Zukunft; leg das Konto still, wenn es aufgelöst ist.");
    const { offen, letzterUmsatz } = await stand(tx, id);
    if (letzterUmsatz && closedOn < letzterUmsatz) {
      throw new BankError(
        `Der letzte Umsatz von ${account.name} ist vom ${formatDate(letzterUmsatz)}. Das Konto lässt sich frühestens zu diesem Tag stilllegen.`,
      );
    }
    if (offen > 0) throw new BankError(offenText(offen));
    // Ein stillgelegtes Konto ist nicht mehr das Standardkonto; „Bank“ zeigt wieder „Alle Konten“
    await tx.update(schema.bankAccounts).set({ closedOn, openByDefault: false }).where(eq(schema.bankAccounts.id, id));
    await verwaisteVormerkungenLoeschen(tx);
  });
}

/** Nimmt ein stillgelegtes Konto wieder auf; Abruf, Import und Status gehen dann wie zuvor weiter */
export async function reopenAccount(actor: string, accountId: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const account = await gesperrt(tx, accountId);
    if (!account.closedOn) throw new BankError(`${account.name} ist nicht stillgelegt.`);
    await tx.update(schema.bankAccounts).set({ closedOn: null }).where(eq(schema.bankAccounts.id, accountId));
  });
}

/** Stillgelegte Konten mit der Zahl ihrer Umsätze, für die Liste zum Wiederaufnehmen */
export async function listClosedAccounts() {
  return db
    .select({
      id: schema.bankAccounts.id,
      name: schema.bankAccounts.name,
      iban: schema.bankAccounts.iban,
      closedOn: sql<string>`${schema.bankAccounts.closedOn}`,
      // Tabelle ausdrücklich nennen: in der Spaltenliste schreibt drizzle nur "id", das träfe in der Unterabfrage t.id
      transactionCount: sql<number>`(select count(*)::int from bank_transactions t where t.bank_account_id = ${schema.bankAccounts}.id)`,
    })
    .from(schema.bankAccounts)
    .where(isNotNull(schema.bankAccounts.closedOn))
    .orderBy(asc(schema.bankAccounts.name));
}

/** Konten, die kein Abruf anfasst: ausgeschlossen (#462) oder stillgelegt; die Verbindung läuft für die anderen Konten weiter */
export async function kontenOhneAbruf(): Promise<Set<string>> {
  const a = schema.bankAccounts;
  const rows = await db
    .select({ id: a.id })
    .from(a)
    .where(or(isNotNull(a.excludedAt), isNotNull(a.closedOn)));
  return new Set(rows.map((r) => r.id));
}

/** Die Konten einer Verbindung, die ein Lauf abrufen soll, mit ihrem heutigen Namen für das Abrufprotokoll (#4221) */
export async function abzurufendeKonten(konten: readonly { bankAccountId: string; name: string }[]): Promise<AbrufKonto[]> {
  const [ohneAbruf, rows] = await Promise.all([
    kontenOhneAbruf(),
    db.select({ id: schema.bankAccounts.id, name: schema.bankAccounts.name }).from(schema.bankAccounts),
  ]);
  const namen = new Map(rows.map((r) => [r.id, r.name]));
  return konten.filter((k) => !ohneAbruf.has(k.bankAccountId)).map((k) => ({ kontoId: k.bankAccountId, kontoName: namen.get(k.bankAccountId) ?? k.name }));
}

/** Meldung statt Abruf: Auch „Jetzt abrufen“ fragt den Anbieter eines stillgelegten Kontos nicht, kein Anlauf, kein Fehler am Zugang */
export const keinAbrufStillgelegt = (konto: { name: string; closedOn: string }) =>
  `${konto.name} ist seit dem ${formatDate(konto.closedOn)} stillgelegt und wird nicht abgerufen. Nimm das Konto unter „Stillgelegte Konten“ wieder auf, wenn es weiterläuft.`;

/** Das Konto, in das Etsy und die Stores schreiben (das älteste des Anbieters), wenn es stillgelegt ist; sonst null */
export async function closedProviderAccount(provider: (typeof schema.bankAccounts.$inferSelect)["provider"] & string) {
  const a = schema.bankAccounts;
  const [konto] = await db.select({ name: a.name, closedOn: a.closedOn }).from(a).where(abrufbaresKonto(provider)).orderBy(asc(a.createdAt)).limit(1);
  return konto?.closedOn ? { name: konto.name, closedOn: konto.closedOn } : null;
}
