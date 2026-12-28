import { bekannteIbans, compactIban, isValidIban, kontaktBankverbindungen, type KontaktBankverbindung } from "@haben/core";
import { and, eq, isNull, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { addKontaktBankverbindung, type GesehenerKontakt, neueBankverbindungSchema, type NeueBankverbindungInput } from "../stammdaten/index.ts";
import { BankError } from "./bank-error.ts";

/** IBAN eines Zahlungseingangs, die der Kontakt der bezahlten Rechnung noch nicht kennt (#915) */
export interface ZahlerIban {
  iban: string;
  /** Name aus dem Umsatz, Vorschlag für den Kontoinhaber */
  kontoinhaber: string;
  contactId: string;
  contactVersion: number;
  contactName: string;
  /** Alle Bankverbindungen des Kontakts, auch deaktivierte */
  bankverbindungen: readonly KontaktBankverbindung[];
}

/** Kontakte der Rechnungen, denen der Umsatz zugeordnet ist, ohne aufgehobene Zuordnungen und Rückbuchungen */
function bezahlteKontakte(q: Db | Tx, transactionId: string) {
  const { allocations: a, contacts: c, invoices } = schema;
  const aufhebung = alias(a, "aufhebung");
  return q
    .selectDistinct({
      id: c.id,
      version: c.version,
      name: c.name,
      iban: c.iban,
      bankverbindungen: c.bankverbindungen,
      sammelkontakt: c.isSammelkontakt,
      abgetreten: sql<boolean>`${invoices.factoring} is not null`,
    })
    .from(a)
    .innerJoin(invoices, eq(invoices.id, a.invoiceId))
    .innerJoin(c, eq(c.id, invoices.contactId))
    .where(
      and(
        eq(a.transactionId, transactionId),
        isNull(a.reversesId),
        notExists(q.select({ id: aufhebung.id }).from(aufhebung).where(eq(aufhebung.reversesId, a.id))),
      ),
    );
}

/**
 * Die IBAN, die „Im Kontakt speichern“ an einem zugeordneten Zahlungseingang anbietet: gültig, dem Kontakt unbekannt und
 * eindeutig seine. Nicht bei einem Sammelkontakt (dort zahlen viele), bei abgetretenen Forderungen (dort zahlt der Factor),
 * bei Rechnungen verschiedener Kontakte und nicht bei der IBAN eines eigenen Kontos.
 */
export async function zahlerIban(transactionId: string, q: Db | Tx = db): Promise<ZahlerIban | null> {
  const t = schema.bankTransactions;
  const [umsatz] = await q.select({ amount: t.amount, iban: t.counterpartyIban, name: t.counterpartyName }).from(t).where(eq(t.id, transactionId));
  if (!umsatz || umsatz.amount <= 0 || !umsatz.iban || !isValidIban(umsatz.iban)) return null;
  const iban = compactIban(umsatz.iban);
  const [kontakt, ...weitere] = await bezahlteKontakte(q, transactionId);
  if (!kontakt || weitere.length > 0 || kontakt.sammelkontakt || kontakt.abgetreten || bekannteIbans(kontakt).includes(iban)) return null;
  const [eigenes] = await q.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).where(eq(schema.bankAccounts.iban, iban)).limit(1);
  if (eigenes) return null;
  const { id: contactId, version: contactVersion, name: contactName } = kontakt;
  return { iban, kontoinhaber: umsatz.name, contactId, contactVersion, contactName, bankverbindungen: kontaktBankverbindungen(kontakt) };
}

/**
 * „Im Kontakt speichern“ an der Zahlung: ihre IBAN als weitere oder bevorzugte Bankverbindung des Kunden. `kontakt` ist der,
 * den die Person im Dialog gesehen hat, in dieser Version.
 */
export async function saveZahlerIban(actor: string, transactionId: string, kontakt: GesehenerKontakt, input: NeueBankverbindungInput): Promise<void> {
  const neu = neueBankverbindungSchema.parse(input);
  await withActor(actor, async (tx) => {
    const angebot = await zahlerIban(transactionId, tx);
    if (angebot?.iban !== neu.iban || angebot.contactId !== kontakt.id)
      throw new BankError("Die Zahlung oder der Kontakt haben sich geändert. Lade die Seite neu.");
    await addKontaktBankverbindung(tx, kontakt, neu);
  });
}
