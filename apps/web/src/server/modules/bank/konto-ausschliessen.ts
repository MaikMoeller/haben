import { formatCurrency } from "@haben/core";
import { formatDate } from "../../../lib/format.ts";
import { asc, eq, isNotNull, sql } from "drizzle-orm";
import { type Db, db, schema, type Tx } from "../../db/index.ts";
import { withActor } from "../../db/actor.ts";
import { abrufInsKonto, abrufZielBehalten } from "./abruf-bindung.ts";
import { BankError } from "./bank-error.ts";
import { verwaisteVormerkungenLoeschen } from "./vormerkungen.ts";

/**
 * Fremdes Bankkonto ausschließen (#462). Zu einem Bankzugang gehören manchmal Konten, die nicht zu dieser Firma gehören
 * (etwa das Konto einer zweiten Firma). Löschen geht nicht: Umsätze sind nach dem Import gesperrt. Ausschließen ist das
 * Gegenstück: Das Konto ist ausgeblendet, nimmt keinen Import und keinen Abruf mehr an und fehlt in Abgleich,
 * Vorschlägen und den Bankdateien des Exports. Gelöscht wird nichts, die Umsätze bleiben in der Datenbank; der Schritt steht im
 * Änderungsprotokoll von bank_accounts. Erlaubt nur, solange keine Zuordnung, Verrechnung oder Ausbuchung eines Umsatzes
 * wirksam ist; Aufgehobenes zählt nicht (#580), bleibt aber mit Gegenzeile stehen und deshalb im Jahresarchiv. Dieselbe
 * Regel prüft ein Trigger (0587), der auch eine gleichzeitige Zuordnung abfängt. Ebenso wenig mit festgeschriebenem oder
 * entworfenem Kontoauszug (#2546); Anlegen, Festschreiben und Ausschließen sperren dafür beide das Konto. Für das Konto eines
 * Zahlungsdienstleisters gilt dasselbe (#2864), solange kein Abruf hineinschreibt; seine Kontonummer bleibt vergeben.
 */

const ERST_AUFHEBEN = "Hebe zuerst alle noch wirksamen Zuordnungen, Verrechnungen und Ausbuchungen auf, dann lässt sich das Konto ausschließen.";

/** Wirksam ist eine Zeile ohne reverses_id und ohne Gegenzeile. Die Summe sagt das nicht: Eine Aufteilung kann 0 ergeben */
const wirksam = (tabelle: "allocations" | "bank_neutralizations" | "write_offs", alias: string) =>
  sql.raw(`${alias}.reverses_id is null and not exists (select 1 from ${tabelle} r where r.reverses_id = ${alias}.id)`);

/** Was dagegen spricht, das Konto auszuschließen; leer, wenn es geht */
async function hindernis(tx: Tx | Db, accountId: string): Promise<string | null> {
  const [row] = await tx.execute<{
    storniert: string | null;
    zugeordnet: string | null;
    verrechnet: string | null;
    ausgebucht: string | null;
    auszug: boolean;
    entwurf: boolean;
    datum: string;
    betrag: string;
    waehrung: string;
    name: string;
  }>(sql`
    with gruende as materialized (
      select
        (select t.id from bank_manual_entries m join bank_transactions t on t.id = m.transaction_id
          where t.bank_account_id = ${accountId} and exists (select 1 from bank_manual_entries r where r.reverses_id = m.id) limit 1) as storniert,
        (select t.id from allocations a join bank_transactions t on t.id = a.transaction_id
          where t.bank_account_id = ${accountId} and ${wirksam("allocations", "a")} limit 1) as zugeordnet,
        (select t.id from bank_neutralizations n join bank_transactions t on t.id in (n.transaction_id, n.counter_transaction_id)
          where t.bank_account_id = ${accountId} and ${wirksam("bank_neutralizations", "n")} limit 1) as verrechnet,
        (select t.id from write_offs w join bank_transactions t on t.id = w.transaction_id
          where t.bank_account_id = ${accountId} and ${wirksam("write_offs", "w")} limit 1) as ausgebucht,
        exists (select 1 from bank_statements s where s.bank_account_id = ${accountId} and s.locked_at is not null
          and not exists (select 1 from bank_statement_cancellations c where c.statement_id = s.id)) as auszug,
        exists (select 1 from bank_statements s where s.bank_account_id = ${accountId} and s.locked_at is null) as entwurf
    )
    select g.*, t.booking_date::text as datum, t.amount as betrag, t.currency as waehrung, t.counterparty_name as name
    from gruende g left join bank_transactions t on t.id = coalesce(g.storniert, g.zugeordnet, g.verrechnet, g.ausgebucht)
  `);
  if (row?.storniert || row?.zugeordnet || row?.verrechnet || row?.ausgebucht) {
    const umsatz = `Umsatz vom ${formatDate(row.datum)} über ${formatCurrency(Number(row.betrag), row.waehrung)}${row.name ? ` (${row.name})` : ""}`;
    // Dieselbe Reihenfolge wie in coalesce. Die Verrechnung eines Stornos bleibt für immer (Trigger 0442).
    if (row.storniert) return `Der ${umsatz} wurde storniert. Ein Storno lässt sich nicht aufheben, deshalb lässt sich das Konto nicht ausschließen.`;
    if (row.zugeordnet) return `Der ${umsatz} ist noch zugeordnet. Teilweise zugeordnete Umsätze findest du unter „Offen“. ${ERST_AUFHEBEN}`;
    if (row.verrechnet) return `Der ${umsatz} ist noch verrechnet. ${ERST_AUFHEBEN}`;
    return `Zum ${umsatz} gibt es noch eine Ausbuchung. ${ERST_AUFHEBEN}`;
  }
  if (row?.auszug)
    return "Zu diesem Konto gibt es einen festgeschriebenen Kontoauszug. Dann gehört das Konto zu dieser Firma und lässt sich nicht ausschließen.";
  // Ein ausgeschlossenes Konto fehlt auf der Seite Kontoauszüge: Der Entwurf bliebe unerreichbar, seine Datei belegt
  if (row?.entwurf) return "Zu diesem Konto gibt es einen Kontoauszug im Entwurf. Lösche ihn zuerst unter Bank › Kontoauszüge.";
  // Der Abruf eines Zahlungsdienstleisters hat nur dieses Konto (ein Bankzugang mehrere): Er liefe ins Leere
  const abruf = await abrufInsKonto(tx, accountId);
  return abruf ? `In dieses Konto schreibt der Abruf von ${abruf}. Entferne zuerst die Verbindung unter Einstellungen › Bank.` : null;
}

/** Warum sich ein Konto nicht ausschließen lässt, für die Oberfläche; null, wenn es geht oder es schon ausgeschlossen ist */
export async function excludeBlocker(accountId: string): Promise<string | null> {
  const [account] = await db.select().from(schema.bankAccounts).where(eq(schema.bankAccounts.id, accountId));
  if (!account || account.excludedAt) return null;
  return hindernis(db, accountId);
}

/** Schließt ein Konto aus, das nicht zu dieser Firma gehört; nur ohne wirksame Zuordnung, Verrechnung oder Ausbuchung */
export async function excludeAccount(actor: string, accountId: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const [account] = await tx.select().from(schema.bankAccounts).where(eq(schema.bankAccounts.id, accountId)).for("update");
    if (!account) throw new BankError("Konto nicht gefunden.");
    if (account.excludedAt) throw new BankError(`${account.name} ist schon ausgeschlossen.`);
    if (account.closedOn) {
      throw new BankError(
        `${account.name} ist stillgelegt und gehört damit zu dieser Firma; es lässt sich nicht ausschließen. Gehört es doch nicht dazu, nimm es zuerst unter „Stillgelegte Konten“ wieder auf.`,
      );
    }
    const grund = await hindernis(tx, accountId);
    if (grund) throw new BankError(grund);
    await tx.update(schema.bankAccounts).set({ excludedAt: sql`now()`, openByDefault: false }).where(eq(schema.bankAccounts.id, accountId));
    await verwaisteVormerkungenLoeschen(tx);
  }).catch(async (error: unknown) => {
    // Der Trigger fängt gleichzeitige Buchungen ab. Erst nach dem Rollback lässt sich der Umsatz nachlesen.
    if (
      error instanceof BankError ||
      !(error instanceof Error) ||
      !/Ein Umsatz des Kontos|Zu einem Umsatz des Kontos/.test(`${error.message} ${String(error.cause ?? "")}`)
    )
      throw error;
    const grund = await excludeBlocker(accountId);
    throw new BankError(`Inzwischen hat sich das Konto geändert. ${grund ?? "Versuche den Ausschluss noch einmal."}`);
  });
}

/** Nimmt ein ausgeschlossenes Konto wieder auf; Umsätze und Import gehen dann wie zuvor weiter */
export async function includeAccount(actor: string, accountId: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const [account] = await tx.select().from(schema.bankAccounts).where(eq(schema.bankAccounts.id, accountId)).for("update");
    if (!account) throw new BankError("Konto nicht gefunden.");
    if (!account.excludedAt) throw new BankError(`${account.name} ist nicht ausgeschlossen.`);
    await abrufZielBehalten(tx, account, () => tx.update(schema.bankAccounts).set({ excludedAt: null }).where(eq(schema.bankAccounts.id, accountId)));
  });
}

/** Ausgeschlossene Konten mit der Zahl ihrer Umsätze, für die Liste zum Wiederaufnehmen */
export async function listExcludedAccounts() {
  const rows = await db
    .select({
      id: schema.bankAccounts.id,
      name: schema.bankAccounts.name,
      iban: schema.bankAccounts.iban,
      excludedAt: schema.bankAccounts.excludedAt,
      // Tabelle ausdrücklich nennen: in der Spaltenliste schreibt drizzle nur "id", das träfe in der Unterabfrage t.id
      transactionCount: sql<number>`(select count(*)::int from bank_transactions t where t.bank_account_id = ${schema.bankAccounts}.id)`,
    })
    .from(schema.bankAccounts)
    .where(isNotNull(schema.bankAccounts.excludedAt))
    .orderBy(asc(schema.bankAccounts.name));
  return rows;
}
