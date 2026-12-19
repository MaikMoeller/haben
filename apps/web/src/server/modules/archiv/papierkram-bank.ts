import { compactIban, isValidIban, kalenderjahr } from "@haben/core";
import { apiBetragInCent, parseDate, type PapierkramClient, type PapierkramRecord } from "@haben/import";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";

const bank = schema.legacyBankTransactions;
const BATCH_SIZE = 250;
const text = z.string().trim().nullish();
const txSchema = z.object({
  id: z.number().int().positive(),
  bank_connection: z.object({ id: z.number().int().positive() }),
  state: z.string().trim().min(1),
  bdate: z.string(),
  valuta: text,
  value: z.union([z.number(), z.string()]),
  currency: z
    .string()
    .trim()
    .regex(/^[A-Z]{3}$/),
  usage: text,
  text,
  from: z.object({ name: text, iban: text }).nullish(),
});

type BankRow = typeof bank.$inferInsert;

/** Bewegungen im Archiv, ohne Aussage über Kontostand oder Vollständigkeit des Zeitraums. */
export async function papierkramBankSums() {
  const yearStart = sql<string>`date_trunc('year', ${bank.date}::timestamp)::date::text`;
  const rows = await db
    .select({
      yearStart,
      accountId: bank.accountId,
      accountName: sql<string | null>`max(${bank.accountName})`,
      currency: bank.currency,
      count: sql<number>`count(*)`.mapWith(Number),
      incoming: sql<number>`coalesce(sum(${bank.amount}) filter (where ${bank.amount} > 0), 0)`.mapWith(Number),
      outgoing: sql<number>`-coalesce(sum(${bank.amount}) filter (where ${bank.amount} < 0), 0)`.mapWith(Number),
    })
    .from(bank)
    .where(eq(bank.source, "papierkram"))
    .groupBy(yearStart, bank.accountId, bank.currency)
    .orderBy(yearStart, bank.accountId, bank.currency);
  return rows.map(({ yearStart, ...row }) => ({ year: kalenderjahr(yearStart), ...row }));
}

function iban(value: unknown): string | null {
  const clean = typeof value === "string" ? compactIban(value) : "";
  return isValidIban(clean) ? clean : null;
}

function accountFields(domain: string, account: PapierkramRecord): Pick<BankRow, "accountId" | "accountName" | "accountIban" | "accountKind"> {
  const accountIban = iban(account.iban);
  return {
    accountId: `papierkram/${domain}/account/${account.id}`,
    accountName: typeof account.name === "string" ? account.name.trim() || null : null,
    accountIban,
    accountKind: account.account_type === "paypal" ? "paypal" : account.account_type === "bank" || accountIban ? "bank" : "offline",
  };
}

function transactionFields(raw: PapierkramRecord, accountId: number) {
  const parsed = txSchema.safeParse(raw);
  if (!parsed.success || parsed.data.bank_connection.id !== accountId) return null;
  const t = parsed.data;
  const date = parseDate(t.bdate);
  const valueDate = t.valuta ? parseDate(t.valuta) : null;
  const amount = apiBetragInCent(String(t.value));
  if (!date || (t.valuta && !valueDate) || amount === null || amount < -2_147_483_648 || amount > 2_147_483_647) return null;
  return {
    date,
    valueDate,
    amount,
    currency: t.currency,
    status: t.state,
    counterpartyName: t.from?.name || null,
    counterpartyIban: iban(t.from?.iban),
    purpose: t.usage || t.text || null,
  };
}

/** Papierkram liefert zu `cleared` keine Belegreferenz. Wir archivieren beide Zustände, ohne Zuordnung oder Buchung. */
export async function importPapierkramBank(
  actor: string,
  importId: string,
  domain: string,
  client: PapierkramClient,
  progress: LexofficeImportProgress,
  signal: AbortSignal,
  save: () => Promise<void>,
): Promise<void> {
  const result = { imported: 0, known: 0, accounts: 0 };
  progress.papierkramBank = result;
  const batch: BankRow[] = [];
  const saveBatch = async () => {
    signal.throwIfAborted();
    if (batch.length === 0) return;
    const inserted = await withActor(actor, (tx) =>
      tx
        .insert(bank)
        .values(batch)
        .onConflictDoNothing({ target: [bank.source, bank.externalId] })
        .returning({ id: bank.id }),
    );
    result.imported += inserted.length;
    result.known += batch.length - inserted.length;
    batch.length = 0;
    await save();
  };

  for await (const entry of client.list("bankConnections")) {
    signal.throwIfAborted();
    const account = accountFields(domain, await client.detail("bankConnections", entry.id));
    for await (const raw of client.transactions(entry.id)) {
      signal.throwIfAborted();
      const externalId = `papierkram/${domain}/bank/${raw.id}`;
      const fields = transactionFields(raw, entry.id);
      if (!fields) {
        progress.failed.push({
          lexofficeId: externalId,
          number: String(raw.id),
          message: "Bankumsatz enthält ungültige Daten oder gehört zu einem anderen Quellkonto.",
        });
        continue;
      }
      batch.push({ source: "papierkram", externalId, importId, ...account, ...fields, raw });
      if (batch.length >= BATCH_SIZE) await saveBatch();
    }
    result.accounts++;
    await saveBatch();
  }
}
