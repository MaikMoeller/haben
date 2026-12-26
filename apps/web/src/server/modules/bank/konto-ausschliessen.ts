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
  const [row] = await tx.execute<{ storniert: boolean; zugeordnet: boolean; verrechnet: boolean; ausgebucht: boolean; auszug: boolean; entwurf: boolean }>(sql`
    select
      exists (select 1 from bank_manual_entries m join bank_transactions t on t.id = m.transaction_id
        where t.bank_account_id = ${accountId} and m.reverses_id is not null) as storniert,
      exists (select 1 from allocations a join bank_transactions t on t.id = a.transaction_id
        where t.bank_account_id = ${accountId} and ${wirksam("allocations", "a")}) as zugeordnet,
      exists (select 1 from bank_neutralizations n join bank_transactions t on t.id in (n.transaction_id, n.counter_transaction_id)
        where t.bank_account_id = ${accountId} and ${wirksam("bank_neutralizations", "n")}) as verrechnet,
      exists (select 1 from write_offs w join bank_transactions t on t.id = w.transaction_id
        where t.bank_account_id = ${accountId} and ${wirksam("write_offs", "w")}) as ausgebucht,
      exists (select 1 from bank_statements s where s.bank_account_id = ${accountId} and s.locked_at is not null
        and not exists (select 1 from bank_statement_cancellations c where c.statement_id = s.id)) as auszug,
      exists (select 1 from bank_statements s where s.bank_account_id = ${accountId} and s.locked_at is null) as entwurf
  `);
  // Die Verrechnung eines Stornos bleibt für immer (Trigger 0442): zuerst melden und nicht zum Aufheben raten
  if (row?.storniert)
    return "Auf diesem Konto wurde ein Umsatz storniert. Ein Storno lässt sich nicht aufheben, deshalb lässt sich das Konto nicht ausschließen.";
  if (row?.zugeordnet) return `Ein Umsatz dieses Kontos ist noch zugeordnet. ${ERST_AUFHEBEN}`;
  if (row?.verrechnet) return `Ein Umsatz dieses Kontos ist noch verrechnet. ${ERST_AUFHEBEN}`;
  if (row?.ausgebucht) return `Zu einem Umsatz dieses Kontos gibt es noch eine Ausbuchung. ${ERST_AUFHEBEN}`;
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
    try {
      await tx.update(schema.bankAccounts).set({ excludedAt: sql`now()`, openByDefault: false }).where(eq(schema.bankAccounts.id, accountId));
    } catch (error) {
      // Eine Zuordnung, die gleichzeitig durchging, fängt der Trigger ab
      if (
        error instanceof Error &&
        /Ein Umsatz des Kontos|Zu einem Umsatz des Kontos/.test(`${error.message} ${String((error as { cause?: unknown }).cause ?? "")}`)
      ) {
        throw new BankError(`Inzwischen wurde ein Umsatz dieses Kontos zugeordnet, verrechnet oder ausgebucht. ${ERST_AUFHEBEN}`);
      }
      throw error;
    }
    await verwaisteVormerkungenLoeschen(tx);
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
