import { INTERNAL_PROVIDERS } from "@haben/import";
import { and, eq, inArray, notInArray, type SQL, sql } from "drizzle-orm";
import { type Db, schema, type Tx } from "../../db/index.ts";
import { BankError } from "./bank-error.ts";

/*
 * Ein Konto bekommt Umsätze nur aus einer Quelle (#306, Schritt 4). Konten, die an einen Abruf in Haben gebunden sind,
 * bekommen keine externe Quelle, auch vor dem ersten Abruf, solange noch keine Quellenbindung in import_sources steht; ein
 * Konto mit externer Quelle bekommt umgekehrt keinen Abruf: nicht beim Verbinden (kontenUebernehmen, Zugang zu PayPal,
 * Stripe und Etsy) und nicht beim ersten Abruf (sourceFor in import-batch.ts).
 */

/**
 * Je Anbindung die Konten, in die ihr Abruf schreibt. Die Zahlungsdienstleister mit Adapter (Stripe, PayPal …) stehen gemeinsam
 * in psp_connections (#1729): ihr gewähltes Konto, ohne Wahl das älteste freie des Anbieters (freiesKonto in zahlungsdienstleister/).
 */
const ANBINDUNGEN = {
  // Zugeordnete Konten jeder Zustimmung, auch ohne identification_hash und vor dem ersten Abruf (bank-sync.ts)
  enablebanking: sql`select (a->>'bankAccountId')::uuid from ${schema.bankConnections} c, jsonb_array_elements(c.accounts) a`,
  vivid: sql`select (a->>'bankAccountId')::uuid from ${schema.vividConnections} c, jsonb_array_elements(c.accounts) a`,
  // Der Abruf schreibt in das älteste Konto des Dienstleisters (providerAccount in etsy/import.ts)
  etsy: pspKonto("etsy", sql`exists (select 1 from ${schema.etsyConnections} where ${schema.etsyConnections.shopId} <> '')`),
  // Amazon (#1947): alle Amazon-Konten, sobald der Zugang eingerichtet ist; der Abruf wählt das Konto nach dem Marktplatz der Abrechnung
  amazon: sql`select ${schema.bankAccounts.id} from ${schema.bankAccounts}
    where ${schema.bankAccounts.purpose} = 'zahlungsdienstleister' and ${schema.bankAccounts.provider} = 'amazon'
      and exists (select 1 from ${schema.amazonSpConnections})`,
  zahlungsdienstleister: sql`select coalesce(c.bank_account_id, (select b.id from ${schema.bankAccounts} b
      where b.purpose = 'zahlungsdienstleister' and b.provider = c.provider
        and b.id not in (select o.bank_account_id from ${schema.pspConnections} o where o.bank_account_id is not null)
      order by b.created_at limit 1))
    from ${schema.pspConnections} c`,
};

/** FinTS hat keinen Anbieter in import_sources, bindet seine Konten aber genauso (fints.ts) */
const FINTS = sql`select (a->>'bankAccountId')::uuid from ${schema.fintsConnections} c, jsonb_array_elements(c.accounts) a`;

function pspKonto(provider: string, verbunden: SQL = sql`true`): SQL {
  return sql`(select ${schema.bankAccounts.id} from ${schema.bankAccounts}
    where ${schema.bankAccounts.purpose} = 'zahlungsdienstleister' and ${schema.bankAccounts.provider} = ${provider} and ${verbunden}
    order by ${schema.bankAccounts.createdAt} limit 1)`;
}

/** Anbindungen, neben denen der Dateiimport bleibt: Amazon liefert per Abruf und Datei dieselben Abrechnungen, das Protokoll erkennt sie (#1947) */
const MIT_DATEI: readonly (keyof typeof ANBINDUNGEN)[] = ["amazon"];

/**
 * Konten mit irgendeiner Quelle: Quellenbindung (auch extern und ohne Stichtag), Bankabruf, FinTS, Etsy, Amazon und die
 * Zahlungsdienstleister mit Adapter. `fuerDatei`: nur die, in die keine Datei darf (#1988), also ohne MIT_DATEI.
 */
export async function gebundeneKonten(tx: Tx | Db, { fuerDatei = false }: { fuerDatei?: boolean } = {}): Promise<string[]> {
  const anbindungen = Object.entries(ANBINDUNGEN)
    .filter(([name]) => !fuerDatei || !MIT_DATEI.includes(name as keyof typeof ANBINDUNGEN))
    .map(([, teil]) => teil);
  const teile = [sql`select ${schema.importSources.bankAccountId} from ${schema.importSources}`, FINTS, ...anbindungen];
  const rows = await tx.execute<{ id: string }>(sql`select distinct id from (${sql.join(teile, sql` union all `)}) k(id) where id is not null`);
  return rows.map((r) => r.id);
}

/**
 * Konten, in die ein Store seine Berichte schreibt (#2900): je eingerichteter Store-Verbindung das älteste Konto des Stores
 * (providerAccount in stores/). Sie stehen nicht in `gebundeneKonten`; „Datei importieren“ bietet die Bankseite an ihnen
 * trotzdem nicht an (#3940). Umsätze von Hand bekommen sie nicht (#2914), sonst stünde der Monat aus dem Bericht ein zweites Mal da.
 */
export async function storeKonten(tx: Tx | Db): Promise<{ id: string; provider: string }[]> {
  const rows = await tx.execute<{ id: string; provider: string }>(sql`select distinct on (b.provider) b.id, b.provider from ${schema.bankAccounts} b
    join ${schema.storeConnections} s on s.store = b.provider
    where b.purpose = 'zahlungsdienstleister'
    order by b.provider, b.created_at`);
  return rows.map((r) => ({ id: r.id, provider: r.provider }));
}

/** Je Konto mit externer Quelle der Satz, warum es keinen Abruf in Haben bekommt */
export async function externeQuellen(tx: Tx | Db, accountIds: string[]): Promise<Map<string, string>> {
  if (accountIds.length === 0) return new Map();
  const quellen = await tx
    .select({ id: schema.bankAccounts.id, provider: schema.importSources.provider, name: schema.bankAccounts.name })
    .from(schema.importSources)
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.importSources.bankAccountId))
    .where(and(inArray(schema.importSources.bankAccountId, accountIds), notInArray(schema.importSources.provider, [...INTERNAL_PROVIDERS])));
  return new Map(
    quellen.map((q) => [
      q.id,
      `Das Konto ${q.name} bekommt seine Umsätze schon über die Schnittstelle (${q.provider}); ein Konto bekommt Umsätze nur aus einer Quelle.`,
    ]),
  );
}

/** Fehler, wenn eines der Konten schon eine externe Quelle hat */
export async function keineExterneQuelle(tx: Tx | Db, accountIds: string[]): Promise<void> {
  const [grund] = (await externeQuellen(tx, accountIds)).values();
  if (grund) throw new BankError(grund);
}

/** Dasselbe für das Konto, in das der Abruf eines Zahlungsdienstleisters schreiben würde, beim Speichern des Zugangs */
export async function keineExterneQuelleFuerAbruf(tx: Tx | Db, provider: "etsy"): Promise<void> {
  const rows = await tx.execute<{ id: string }>(sql`select id from ${pspKonto(provider)} k(id)`);
  await keineExterneQuelle(
    tx,
    rows.map((r) => r.id),
  );
}
