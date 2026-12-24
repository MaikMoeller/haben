import { isValidIban, PAYMENT_PROVIDERS } from "@haben/core";
import { PSP_FORMAT_PROVIDER, PSP_FORMATS, type ParsedStatement } from "@haben/import";
import { and, eq, isNull, sql } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { accountForIban, normalizeIban } from "./accounts.ts";
import { BankError, KontoWaehlenError } from "./bank-error.ts";

/**
 * Konto für einen Kontoauszug: das gewählte (passend zu IBAN und Art der Datei) oder, ohne Wahl, das zur IBAN der Datei;
 * fehlt es, wird es angelegt
 * (nie für eine Kartendatei, #3864). Ein ausgeschlossenes Konto nimmt nichts an.
 */
export async function importAccount(tx: Tx, statement: ParsedStatement, filename: string, accountId: string | null) {
  let account: typeof schema.bankAccounts.$inferSelect | undefined;
  const fileIban = statement.accountIban ? normalizeIban(statement.accountIban) : null;
  if (accountId) {
    [account] = await tx.select().from(schema.bankAccounts).where(eq(schema.bankAccounts.id, accountId));
    if (!account) throw new BankError("Konto nicht gefunden.");
    if (fileIban && fileIban !== account.iban && !(await karteOhneIbanNimmt(tx, statement, account, fileIban))) {
      throw new BankError(`Die Datei gehört zum Konto ${fileIban}, nicht zu ${account.name}.`);
    }
    // Export eines Zahlungsdienstleisters nur in dessen Konto, ein Kontoauszug nie dorthin
    const providerFile = PSP_FORMATS.includes(statement.format);
    if (providerFile !== (account.purpose === "zahlungsdienstleister")) {
      // Falsches Konto gewählt: Die Meldung auf der Bankseite fragt nach dem richtigen (#1951)
      throw new KontoWaehlenError(
        providerFile
          ? `${filename}: Das ist der Export eines Zahlungsdienstleisters. Wähle das Konto des Dienstleisters.`
          : `${filename}: ${account.name} ist ein Zahlungsdienstleister; dorthin gehört nur dessen Export.`,
      );
    }
    // Und nur in das Konto des Dienstleisters, von dem er stammt: ein Shopify-Export nicht ins PayPal-Konto. Ein Konto
    // „Anderer Zahlungsdienstleister“ nimmt jeden an (außer der Amazon-Abrechnung, die ihren Marktplatz prüft), damit ältere
    // Konten ohne eigenen Anbieter importfähig bleiben.
    const fileProvider = PSP_FORMAT_PROVIDER[statement.format];
    if (fileProvider && account.provider && account.provider !== "sonstige" && account.provider !== fileProvider) {
      const label = PAYMENT_PROVIDERS[fileProvider].label;
      throw new KontoWaehlenError(
        `${filename}: Das ist ein Export von ${label}, das Konto ${account.name} gehört zu ${PAYMENT_PROVIDERS[account.provider].label}. Wähle das Konto von ${label}.`,
      );
    }
    if (statement.format === "easybank-xlsx") nurKreditkarte(filename, account);
  } else if (statement.format === "easybank-xlsx") {
    account = await karteZurIban(tx, filename, fileIban!);
  } else if (fileIban) {
    account = await accountForIban(tx, fileIban, statement.accountName);
  } else if (PSP_FORMATS.includes(statement.format)) {
    // Eine Amazon-Abrechnung nennt ihren Marktplatz in der Datei; dann steht das Konto fest (#1947)
    account = statement.format === "amazon-settlement" ? await amazonKontoFuerMarktplatz(tx, filename, statement.marketplace) : undefined;
    if (!account) throw new KontoWaehlenError(`${filename}: Export eines Zahlungsdienstleisters. Wähle das Konto des Dienstleisters.`);
  } else {
    throw new KontoWaehlenError(`${filename}: Die Datei nennt keine IBAN. Wähle das Konto, zu dem sie gehört.`);
  }
  // Ein Konto, das nicht zu dieser Firma gehört (#462), nimmt nichts mehr an: weder eine Datei noch der Abruf
  if (account.excludedAt) {
    throw new BankError(`${filename}: Das Konto ${account.name} ist ausgeschlossen. Bitte erst unter „Ausgeschlossene Konten“ wieder aufnehmen.`);
  }
  // Marktplatzprüfung: eine Amazon-Abrechnung gehört nur in das Konto ihres Marktplatzes. Nennt die Datei einen
  // Marktplatz, muss er zum Konto passen; sonst wird nichts geschrieben, statt im falschen Verrechnungskonto zu landen.
  if (statement.marketplace) {
    if (!account.marketplace) {
      throw new BankError(`${filename}: Das Konto ${account.name} ist kein Amazon-Konto. Wähle das Amazon-Konto für ${statement.marketplace}.`);
    }
    if (account.marketplace.toLowerCase() !== statement.marketplace.toLowerCase()) {
      throw new BankError(
        `${filename}: Diese Abrechnung gehört zu ${statement.marketplace}; das Konto ${account.name} ist für ${account.marketplace} eingerichtet.`,
      );
    }
  } else if (statement.format === "amazon-settlement" && account.provider !== "amazon") {
    // Nennt die Abrechnung keinen Marktplatz (etwa nur Sonderzeilen ohne marketplace-name), darf sie trotzdem nicht in
    // ein fremdes Verrechnungskonto; sonst umginge ein solcher Report die Prüfung.
    throw new KontoWaehlenError(`${filename}: Das ist eine Amazon-Abrechnung. Wähle das Amazon-Konto.`);
  }
  return account;
}

/** Die Excel-Datei der easybank enthält Kartenumsätze und gehört nur in eine Kreditkarte (#3864) */
function nurKreditkarte(filename: string, account: typeof schema.bankAccounts.$inferSelect) {
  if (account.purpose === "kreditkarte") return;
  throw new BankError(
    `${filename}: Das sind Kreditkartenumsätze; ${account.name} ist keine Kreditkarte. Stell unter „Name und Zweck“ den Zweck „Kreditkarte“ ein.`,
  );
}

/**
 * Die IBAN einer Karte ist freiwillig (#3864): Eine gewählte Karte ohne IBAN nimmt die Kartendatei an, solange kein
 * anderes Konto deren IBAN trägt.
 */
async function karteOhneIbanNimmt(tx: Tx, statement: ParsedStatement, account: typeof schema.bankAccounts.$inferSelect, iban: string) {
  if (statement.format !== "easybank-xlsx" || account.purpose !== "kreditkarte" || account.iban) return false;
  const [anderes] = await tx.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).where(eq(schema.bankAccounts.iban, iban));
  return !anderes;
}

/**
 * Die erste easybank-Datei gibt einer Karte ohne IBAN ihre IBAN, spätere Dateien müssen dazu passen (#3864). `account` ist die
 * gesperrte Zeile: Ein zweiter, gleichzeitiger Import sieht die IBAN des ersten. Eine IBAN mit falscher Prüfziffer bleibt
 * draußen, denn sie ließe sich nicht mehr ändern.
 */
export async function kartenIbanUebernehmen(tx: Tx, statement: ParsedStatement, account: typeof schema.bankAccounts.$inferSelect): Promise<ParsedStatement> {
  const iban = statement.format === "easybank-xlsx" ? statement.accountIban : undefined;
  if (!iban || account.iban === iban) return statement;
  if (account.iban) throw new BankError(`Die Datei gehört zum Konto ${iban}, nicht zu ${account.name}.`);
  if (!isValidIban(iban)) {
    const hinweis = `Die Prüfziffer der IBAN ${iban} aus der Datei stimmt nicht. Haben hat sie nicht in die Karte ${account.name} übernommen.`;
    return { ...statement, warnings: [...statement.warnings, hinweis] };
  }
  await tx.update(schema.bankAccounts).set({ iban }).where(eq(schema.bankAccounts.id, account.id));
  const hinweis = `Die IBAN ${iban} aus der Datei steht jetzt in der Karte ${account.name} und lässt sich nicht mehr ändern.`;
  return { ...statement, warnings: [...statement.warnings, hinweis] };
}

/** Die Karte mit der IBAN der Datei; anders als bei einem Kontoauszug legt Haben kein Konto an, es wäre ein Geschäftskonto (#3864) */
async function karteZurIban(tx: Tx, filename: string, iban: string) {
  const [account] = await tx.select().from(schema.bankAccounts).where(eq(schema.bankAccounts.iban, iban));
  if (!account) throw new KontoWaehlenError(`${filename}: Keine Kreditkarte hat die IBAN ${iban}. Wähle die Karte, zu der die Datei gehört.`);
  nurKreditkarte(filename, account);
  return account;
}

/**
 * Amazon-Abrechnung ohne Kontoangabe: Der Marktplatz steht in der Datei, also im einzigen aktiven Amazon-Konto dieses Marktplatzes
 * (#1947), wie beim Abruf über die SP-API. Ohne Marktplatz oder bei mehreren Konten bleibt die Wahl beim Menschen.
 */
async function amazonKontoFuerMarktplatz(tx: Tx, filename: string, marketplace: string | undefined) {
  if (!marketplace) return undefined;
  const konten = await tx
    .select()
    .from(schema.bankAccounts)
    .where(
      and(
        eq(schema.bankAccounts.purpose, "zahlungsdienstleister"),
        eq(schema.bankAccounts.provider, "amazon"),
        isNull(schema.bankAccounts.excludedAt),
        sql`lower(${schema.bankAccounts.marketplace}) = lower(${marketplace})`,
      ),
    );
  if (konten.length === 1) return konten[0];
  if (konten.length > 1) throw new KontoWaehlenError(`${filename}: Zu ${marketplace} gibt es ${konten.length} Amazon-Konten. Wähle das richtige.`);
  throw new KontoWaehlenError(
    `${filename}: Es gibt noch kein Amazon-Konto für ${marketplace}. Lege eins über „Konto verbinden › Zahlungsdienstleister hinzufügen › Amazon“ an und importiere die Datei dann erneut.`,
  );
}
