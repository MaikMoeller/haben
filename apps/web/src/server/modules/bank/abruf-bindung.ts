import { PAYMENT_PROVIDERS } from "@haben/core";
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
      where b.purpose = 'zahlungsdienstleister' and b.excluded_at is null and b.provider = c.provider
        and b.id not in (select o.bank_account_id from ${schema.pspConnections} o where o.bank_account_id is not null)
      order by b.created_at limit 1))
    from ${schema.pspConnections} c`,
};

/**
 * Konten, unter denen Etsy und die Stores das älteste nehmen: betriebliche ihres Anbieters. Ein ausgeschlossenes zählt nicht,
 * ein Privatkonto bei dem Anbieter auch nicht (#2864); ein stillgelegtes schon, der Abruf ruht dann (closedProviderAccount)
 */
export function abrufbaresKonto(provider: string): SQL {
  return sql`${schema.bankAccounts.purpose} = 'zahlungsdienstleister' and ${schema.bankAccounts.provider} = ${provider} and ${schema.bankAccounts.excludedAt} is null`;
}

/** FinTS hat keinen Anbieter in import_sources, bindet seine Konten aber genauso (fints.ts) */
const FINTS = sql`select (a->>'bankAccountId')::uuid from ${schema.fintsConnections} c, jsonb_array_elements(c.accounts) a`;

function pspKonto(provider: string, verbunden: SQL = sql`true`): SQL {
  return sql`(select ${schema.bankAccounts.id} from ${schema.bankAccounts}
    where ${abrufbaresKonto(provider)} and ${verbunden}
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
    where b.purpose = 'zahlungsdienstleister' and b.excluded_at is null
    order by b.provider, b.created_at`);
  return rows.map((r) => ({ id: r.id, provider: r.provider }));
}

/**
 * Konten, in die Etsy und die Stores gerade schreiben, je Anbieter eines. Kein Zugang nennt sein Konto, es ist immer das
 * älteste passende (abrufbaresKonto): Ein Ausschluss oder ein anderer Zweck könnte das Ziel deshalb still verschieben.
 */
async function festeZiele(tx: Tx | Db): Promise<{ id: string; provider: string }[]> {
  const etsy = await tx.execute<{ id: string | null }>(sql`select ${ANBINDUNGEN.etsy} as id`);
  return [...etsy.flatMap(({ id }) => (id ? [{ id, provider: "etsy" }] : [])), ...(await storeKonten(tx))];
}

const anbieterName = (provider: string) => PAYMENT_PROVIDERS[provider as keyof typeof PAYMENT_PROVIDERS]?.label ?? provider;

/** Anbieter, dessen Abruf in dieses Konto schreibt (Zahlungsdienstleister mit Adapter, Etsy, Stores); null, wenn keiner */
export async function abrufInsKonto(tx: Tx | Db, accountId: string): Promise<string | null> {
  const [psp] = await tx
    .select({ provider: schema.pspConnections.provider })
    .from(schema.pspConnections)
    .where(eq(schema.pspConnections.bankAccountId, accountId));
  const provider = psp?.provider ?? (await festeZiele(tx)).find((z) => z.id === accountId)?.provider;
  return provider ? anbieterName(provider) : null;
}

/** Führt eine Änderung am Konto aus und lehnt sie ab, wenn der Abruf von Etsy oder einem Store danach in ein anderes Konto schriebe */
export async function abrufZielBehalten(tx: Tx, konto: { id: string; name: string }, aendern: () => Promise<unknown>): Promise<void> {
  const vorher = await festeZiele(tx);
  await aendern();
  const nachher = new Set((await festeZiele(tx)).map((z) => z.id));
  const verloren = vorher.find((z) => !nachher.has(z.id));
  if (!verloren) return;
  const name = anbieterName(verloren.provider);
  throw new BankError(
    verloren.id === konto.id
      ? `In ${konto.name} schreibt der Abruf von ${name}. Entferne zuerst die Verbindung unter Einstellungen › Bank.`
      : `Der Abruf von ${name} schreibt schon in ein anderes Konto und wechselte sonst zu ${konto.name}. Entferne zuerst die Verbindung unter Einstellungen › Bank.`,
  );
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
