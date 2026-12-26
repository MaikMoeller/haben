import { compactIban, inCents, isValidIban, PAYMENT_PROVIDERS } from "@haben/core";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { formatDate } from "../../../lib/format.ts";
import { withActor } from "../../db/actor.ts";
import { bankNeutralizedSql, bankOpenAmountSql, bankPrivateMarkedSql } from "../../db/bank-open.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { sha256Of } from "../../storage.ts";
import { today } from "../../today.ts";
import { gebundeneKonten, storeKonten } from "./abruf-bindung.ts";
import { gbrPartnerNumberSchema } from "../stammdaten/index.ts";
import { allocateIn } from "./allocation.ts";
import { lockPaymentTargets, lockTransactions } from "./payment-booking.ts";
import { BankError } from "./bank-error.ts";
import { vonHandVorlage, type ZahlungsZiel, zahlungsZielSchema, zielPruefen } from "./von-hand-zahlung.ts";

/*
 * Umsätze von Hand (#1867): Wer sein Konto nicht mit Haben verbindet und keine Datei importiert, trägt Ein- und Ausgänge
 * selbst ein, auf einem Bankkonto wie bei einem Zahlungsdienstleister (#2914). Ein solcher Umsatz ist ein Bankumsatz wie
 * jeder andere (Vorschläge, Zuordnung, Teilzahlung), mit einem eigenen Import im Format „hand“. Er bleibt unverändert;
 * einen Fehler hebt ein Storno auf: eine Gegenzeile am selben Tag, mit dem Original verrechnet (#457). Die Fundstelle auf
 * dem Kontoauszug oder in der Kontoübersicht des Anbieters (GoBD, Rz. 71 bis 74) lässt sich nachtragen: Jeder Nachtrag ist
 * eine eigene Zeile, es gilt die letzte. Von Rechnung oder Beleg aus nennt der Eintrag sein Ziel und wird ihm in derselben
 * Transaktion zugeordnet (von-hand-zahlung.ts).
 */

export const FORMAT_VON_HAND = "hand";

const STORNO_NOTIZ = "Storno eines von Hand eingetragenen Umsatzes";

const referenceSchema = z.string().trim().max(200, "Die Fundstelle hat höchstens 200 Zeichen.");

export const umsatzEintragenSchema = z.object({
  /** Vergibt die Oberfläche je geöffnetem Dialog: derselbe Klick zweimal legt nichts doppelt an */
  id: z.uuid(),
  bankAccountId: z.uuid(),
  bookingDate: z.iso.date(),
  /** Eingang positiv, Ausgang negativ */
  amount: inCents(
    z
      .number()
      .int()
      .min(-100_000_000)
      .max(100_000_000)
      .refine((cent) => cent !== 0, "Betrag fehlt"),
  ),
  counterpartyName: z.string().trim().min(1, "Gegenpartei fehlt").max(200),
  purpose: z.string().trim().max(500).default(""),
  counterpartyIban: z
    .string()
    .transform(compactIban)
    .refine((iban) => iban === "" || isValidIban(iban), "IBAN ist ungültig (Prüfziffer oder Länge)")
    .optional(),
  reference: referenceSchema.default(""),
  /** Von Rechnung oder Beleg aus: der Umsatz wird ihm gleich zugeordnet, über den ganzen Betrag */
  ziel: zahlungsZielSchema.optional(),
  partnerNumber: gbrPartnerNumberSchema.optional(),
});

export type UmsatzEintragenInput = z.input<typeof umsatzEintragenSchema>;

/**
 * Konten mit einer anderen Quelle, je Konto der Grund: Abruf, Schnittstelle oder externe Quelle (`gebundeneKonten`) und die
 * Konten der Stores, die ihre Berichte selbst abrufen. Eine Stelle für den Eintrag und die Oberfläche.
 */
async function andereQuelle(q: Tx | typeof db): Promise<Map<string, (name: string) => string>> {
  const eineQuelle = "ein Konto bekommt Umsätze nur aus einer Quelle.";
  const abruf = (name: string) => `Das Konto ${name} bekommt seine Umsätze schon aus einem Abruf oder einer Schnittstelle; ${eineQuelle}`;
  const store = (provider: string) => {
    const label = PAYMENT_PROVIDERS[provider as keyof typeof PAYMENT_PROVIDERS]?.label ?? provider;
    return (name: string) => `Das Konto ${name} bekommt seine Umsätze aus den Berichten von ${label}; ${eineQuelle}`;
  };
  return new Map([
    ...(await gebundeneKonten(q)).map((id) => [id, abruf] as const),
    ...(await storeKonten(q)).map(({ id, provider }) => [id, store(provider)] as const),
  ]);
}

/** Konto sperren und prüfen, dass es Umsätze von Hand bekommen darf; liefert den letzten Tag aus einer anderen Quelle */
async function kontoFuerEintrag(tx: Tx, accountId: string) {
  const [konto] = await tx.select().from(schema.bankAccounts).where(eq(schema.bankAccounts.id, accountId)).for("update");
  if (!konto || konto.excludedAt) throw new BankError("Das Konto ist ausgeschlossen oder nicht mehr vorhanden.");
  const grund = (await andereQuelle(tx)).get(konto.id);
  if (grund) throw new BankError(grund(konto.name));
  // Ein Import deckt seinen Zeitraum ab, auch nach seinem letzten Umsatz (der Auszug belegt: bis dahin nichts weiter)
  const [importiert] = await tx
    .select({ tag: sql<string | null>`greatest(max(${schema.bankImports.periodTo}), max(${schema.bankTransactions.bookingDate}))::text` })
    .from(schema.bankImports)
    .leftJoin(schema.bankTransactions, eq(schema.bankTransactions.importId, schema.bankImports.id))
    .where(and(eq(schema.bankImports.bankAccountId, konto.id), ne(schema.bankImports.format, FORMAT_VON_HAND)));
  return { konto, letzterImportierter: importiert?.tag ?? null };
}

/** Import und Umsatz anlegen; der Hash nennt den Eintrag, damit zwei gleiche echte Zahlungen am selben Tag beide stehen */
async function umsatzAnlegen(
  tx: Tx,
  entryId: string,
  accountId: string,
  umsatz: { bookingDate: string; amount: number; counterpartyName: string; purpose: string; counterpartyIban: string | null },
) {
  const [importRow] = await tx
    .insert(schema.bankImports)
    .values({
      bankAccountId: accountId,
      filename: "Von Hand",
      sha256: sha256Of(new TextEncoder().encode(JSON.stringify({ entryId, accountId, ...umsatz }))),
      format: FORMAT_VON_HAND,
      periodFrom: umsatz.bookingDate,
      periodTo: umsatz.bookingDate,
      added: 1,
      skipped: 0,
    })
    .returning({ id: schema.bankImports.id });
  const [transaction] = await tx
    .insert(schema.bankTransactions)
    .values({ bankAccountId: accountId, importId: importRow!.id, ...umsatz, currency: "EUR", dedupHash: `hand:${entryId}` })
    .returning({ id: schema.bankTransactions.id });
  return transaction!.id;
}

/** Trägt einen Umsatz ein; derselbe Eintrag (`id`) ein zweites Mal liefert den schon angelegten */
export async function umsatzEintragen(actor: string, input: UmsatzEintragenInput): Promise<{ transactionId: string }> {
  const data = umsatzEintragenSchema.parse(input);
  return withActor(actor, async (tx) => {
    const { konto, letzterImportierter } = await kontoFuerEintrag(tx, data.bankAccountId);
    const [schonDa] = await tx.select().from(schema.bankManualEntries).where(eq(schema.bankManualEntries.id, data.id));
    if (schonDa) return { transactionId: schonDa.transactionId };
    if (data.ziel) await zielPruefen(data.ziel, data.amount);
    if (data.bookingDate > today()) throw new BankError("Das Datum liegt in der Zukunft; trag den Umsatz ein, wenn er gebucht ist.");
    if (konto.closedOn && data.bookingDate > konto.closedOn) {
      throw new BankError(`${konto.name} ist seit dem ${formatDate(konto.closedOn)} stillgelegt und nimmt keine späteren Umsätze an.`);
    }
    if (letzterImportierter && data.bookingDate <= letzterImportierter) {
      throw new BankError(
        `Für ${konto.name} sind Umsätze bis ${formatDate(letzterImportierter)} importiert. Von Hand trägst du erst Umsätze ab dem Tag danach ein; ein Konto bekommt Umsätze nur aus einer Quelle.`,
      );
    }
    // Schon das Anlegen des Imports schreibt ins Änderungsprotokoll.
    if (data.ziel) await lockPaymentTargets(tx, [{ ...data.ziel, counterpartyIban: data.counterpartyIban }]);
    const transactionId = await umsatzAnlegen(tx, data.id, konto.id, {
      bookingDate: data.bookingDate,
      amount: data.amount,
      counterpartyName: data.counterpartyName,
      purpose: data.purpose,
      counterpartyIban: data.counterpartyIban || null,
    });
    await tx.insert(schema.bankManualEntries).values({ id: data.id, transactionId, createdBy: actor });
    if (data.reference) await tx.insert(schema.bankManualEntryReferences).values({ entryId: data.id, reference: data.reference, createdBy: actor });
    // Scheitert die Zuordnung (offener Betrag, abgegebene Voranmeldung), bleibt auch der Umsatz nicht stehen
    if (data.ziel) await allocateIn(tx, { ...data.ziel, transactionId, amount: data.amount, partnerNumber: data.partnerNumber });
    return { transactionId };
  });
}

/** Der Eintrag zu einem Umsatz, gesperrt, mit dem, was ein Storno wissen muss */
async function eintragZumUmsatz(tx: Tx, transactionId: string) {
  // Erst die nächste Abfrage sieht nach dem Warten auch die Kennzeichnung oder Verrechnung.
  await lockTransactions(tx, [transactionId]);
  const [row] = await tx
    .select({
      entry: schema.bankManualEntries,
      transaction: schema.bankTransactions,
      open: bankOpenAmountSql.mapWith(Number),
      neutralized: bankNeutralizedSql.mapWith(Boolean),
      privat: bankPrivateMarkedSql.mapWith(Boolean),
    })
    .from(schema.bankManualEntries)
    .innerJoin(schema.bankTransactions, eq(schema.bankTransactions.id, schema.bankManualEntries.transactionId))
    .where(eq(schema.bankManualEntries.transactionId, transactionId))
    // Die Gegenzeile verweist auf den Eintrag. Vor dem Protokoll sperren, wie beim Nachtragen der Fundstelle.
    .for("update", { of: schema.bankManualEntries });
  if (!row) throw new BankError("Nur von Hand eingetragene Umsätze lassen sich hier stornieren.");
  return row;
}

/**
 * Storniert einen von Hand eingetragenen Umsatz: Gegenzeile mit umgekehrtem Betrag am selben Buchungstag, damit der Saldo
 * an keinem Tag springt, und mit dem Original verrechnet. Beide gelten danach als erledigt, ohne Buchung.
 */
export async function umsatzStornieren(actor: string, transactionId: string): Promise<{ transactionId: string }> {
  return withActor(actor, async (tx) => {
    // Das Konto vor dem Umsatz sperren, wie ein Abruf. Ohne Prüfung der Quelle: Ein Storno berichtigt einen alten Eintrag,
    // auch wenn das Konto inzwischen eine andere Quelle hat
    const [konto] = await tx
      .select({ excludedAt: schema.bankAccounts.excludedAt })
      .from(schema.bankAccounts)
      .innerJoin(schema.bankTransactions, eq(schema.bankTransactions.bankAccountId, schema.bankAccounts.id))
      .where(eq(schema.bankTransactions.id, transactionId))
      .for("update", { of: schema.bankAccounts });
    const { entry, transaction, open, neutralized, privat } = await eintragZumUmsatz(tx, transactionId);
    if (entry.reversesId) throw new BankError("Das ist schon die Gegenzeile eines Stornos.");
    const [storno] = await tx.select().from(schema.bankManualEntries).where(eq(schema.bankManualEntries.reversesId, entry.id));
    if (storno) throw new BankError("Der Umsatz ist schon storniert.");
    if (neutralized) throw new BankError("Der Umsatz ist verrechnet. Erst die Verrechnung aufheben.");
    if (open !== transaction.amount) throw new BankError("Der Umsatz ist ganz oder teilweise zugeordnet. Erst die Zuordnung aufheben.");
    if (privat) throw new BankError("Der Umsatz ist als privat gekennzeichnet. Erst die Kennzeichnung aufheben.");
    if (!konto || konto.excludedAt) throw new BankError("Das Konto ist ausgeschlossen oder nicht mehr vorhanden.");
    const id = crypto.randomUUID();
    const gegenzeile = await umsatzAnlegen(tx, id, transaction.bankAccountId, {
      bookingDate: transaction.bookingDate,
      amount: -transaction.amount,
      counterpartyName: transaction.counterpartyName,
      purpose: `Storno: ${transaction.purpose}`.slice(0, 500),
      counterpartyIban: transaction.counterpartyIban,
    });
    await tx.insert(schema.bankManualEntries).values({ id, transactionId: gegenzeile, reversesId: entry.id, createdBy: actor });
    await tx.insert(schema.bankNeutralizations).values({ transactionId, counterTransactionId: gegenzeile, note: STORNO_NOTIZ, createdBy: actor });
    return { transactionId: gegenzeile };
  });
}

export const fundstelleSchema = z.object({ transactionId: z.uuid(), reference: referenceSchema });

/** Letzte Fundstelle eines Eintrags; leer, solange keine eingetragen ist */
async function letzteFundstelle(q: Tx | typeof db, entryId: string): Promise<string> {
  const r = schema.bankManualEntryReferences;
  const [row] = await q.select({ reference: r.reference }).from(r).where(eq(r.entryId, entryId)).orderBy(desc(r.createdAt)).limit(1);
  return row?.reference ?? "";
}

/** Trägt die Fundstelle auf dem Kontoauszug oder in der Kontoübersicht des Anbieters nach: eine neue Zeile, die frühere bleibt im Verlauf; der Umsatz bleibt, wie er ist */
export async function fundstelleSetzen(actor: string, input: z.input<typeof fundstelleSchema>): Promise<void> {
  const data = fundstelleSchema.parse(input);
  await withActor(actor, async (tx) => {
    const e = schema.bankManualEntries;
    // Die Sperre reiht gleichzeitige Nachträge ein; clock_timestamp() ordnet sie, auch innerhalb derselben Transaktion
    const [entry] = await tx.select().from(e).where(eq(e.transactionId, data.transactionId)).for("update");
    if (!entry) throw new BankError("Eine Fundstelle gibt es nur an einem von Hand eingetragenen Umsatz.");
    if (entry.reversesId) throw new BankError("Die Gegenzeile eines Stornos steht auf keinem Auszug und hat keine Fundstelle.");
    if ((await letzteFundstelle(tx, entry.id)) === data.reference) return;
    await tx
      .insert(schema.bankManualEntryReferences)
      .values({ entryId: entry.id, reference: data.reference, createdBy: actor, createdAt: sql`clock_timestamp()` });
  });
}

/** Konten, auf denen sich Umsätze von Hand eintragen lassen: Bankkonten und Zahlungsdienstleister ohne Abruf und ohne externe Quelle */
export async function vonHandKonten(konten: readonly { id: string; excludedAt: Date | null }[]): Promise<string[]> {
  const belegt = await andereQuelle(db);
  return konten.filter((k) => !k.excludedAt && !belegt.has(k.id)).map((k) => k.id);
}

/** „Zahlung von Hand eintragen“ an Rechnung oder Beleg (#1867): Inhaber, ein Konto für Umsätze von Hand, Posten offen */
export async function zahlungVonHandMoeglich(rolle: string, ziel: ZahlungsZiel): Promise<boolean> {
  if (rolle !== "inhaber" || (await vonHandVorlage(ziel)) === null) return false;
  const konten = await db.select({ id: schema.bankAccounts.id, excludedAt: schema.bankAccounts.excludedAt }).from(schema.bankAccounts);
  return (await vonHandKonten(konten)).length > 0;
}

export type VonHand = {
  reference: string;
  createdBy: string;
  createdAt: Date;
  storniert: boolean;
  stornoVon: string | null;
  /** Anbieter des Kontos: Bei einem Zahlungsdienstleister steht die Fundstelle in dessen Kontoübersicht, nicht auf einem Kontoauszug */
  provider: string | null;
};

/** Angaben zu einem Umsatz von Hand für die Umsatzdetails; null bei jedem anderen Umsatz */
export async function vonHand(transactionId: string): Promise<VonHand | null> {
  const e = schema.bankManualEntries;
  const [row] = await db
    .select({ entry: e, provider: schema.bankAccounts.provider })
    .from(e)
    .innerJoin(schema.bankTransactions, eq(schema.bankTransactions.id, e.transactionId))
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.bankTransactions.bankAccountId))
    .where(eq(e.transactionId, transactionId));
  if (!row) return null;
  const { entry, provider } = row;
  const [storno] = await db.select({ id: e.id }).from(e).where(eq(e.reversesId, entry.id));
  const [original] = entry.reversesId ? await db.select({ transactionId: e.transactionId }).from(e).where(eq(e.id, entry.reversesId)) : [];
  return {
    reference: await letzteFundstelle(db, entry.id),
    createdBy: entry.createdBy,
    createdAt: entry.createdAt,
    storniert: Boolean(storno),
    stornoVon: original?.transactionId ?? null,
    provider,
  };
}
