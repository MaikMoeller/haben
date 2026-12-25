import type { Cents, PaymentProvider } from "@haben/core";

export type StatementFormat =
  | "dkb-csv"
  | "dkb-csv-alt"
  | "n26-csv"
  /** Kontoauszug von Swan (CSV mit Kopfblock, Datum TT/MM/JJJJ) */
  | "swan-csv"
  /** Umsätze aus dem Online-Banking der Commerzbank (Semikolon-CSV ohne Kontostand) */
  | "commerzbank-csv"
  /** Umsätze aus dem Online-Banking der BW-Bank, Baden-Württembergische Bank (Semikolon-CSV mit „Auftragskonto“, ohne Kontostand) */
  | "bw-bank-csv"
  /** Umsatzanzeige der ING (Semikolon-CSV mit Kopfblock, Saldo je Zeile; auch als gefilterter Export) */
  | "ing-csv"
  /** Umsätze eines Kontos oder einer Pocket bei C24 (Komma-CSV ohne IBAN und Kontostand) */
  | "c24-csv"
  /** Umsätze aus dem Online-Banking der Deutschen Bank, Norisbank und Postbank (Semikolon-CSV mit Kopfblock) */
  | "deutsche-bank-group-csv"
  /** Umsatzübersicht der Consorsbank (Semikolon-CSV mit Kopfblock, ohne eigene IBAN) */
  | "consorsbank-csv"
  /** Umsätze aus dem Online-Banking der Volks- und Raiffeisenbanken (Semikolon-CSV, eigene IBAN und Saldo je Zeile, #2496) */
  | "volksbank-csv"
  /** Kreditkartenumsätze der easybank aus dem Excel-Export, nur in eine Karte (#3864) */
  | "easybank-xlsx"
  /** Unbekannte Bank-CSV, Spalten von Hand zugeordnet (#1275) */
  | "csv-zuordnung"
  | "camt053"
  | "enablebanking"
  /** Abruf über FinTS (HKKAZ mit MT940 oder HKCAZ mit CAMT.052), #654 */
  | "fints"
  /** Abruf über die Vivid Business API, #1393 */
  | "vivid"
  /** Kontobewegungen aus dem Accountable-Export (Daten.xlsx, Sheet „Kontobewegungen“) */
  | "accountable-xlsx"
  | "paypal-csv"
  /** Abruf der Transaction Search über die PayPal-API (#1512) */
  | "paypal-api"
  | "stripe-csv"
  /** Abruf der Balance Transactions über die Stripe-API (#1280) */
  | "stripe-api"
  | "shopify-payments-csv"
  | "ebay-csv"
  | "ebay-api"
  /** Abrechnung (Settlement Report) eines Amazon-Marktplatzes, Tab-getrennt (Seller Central › Berichte › Zahlungen) */
  | "amazon-settlement"
  | "etsy-csv"
  /** Zahlungsverlauf von Etsy Payments über die Open API v3 (kein Dateiimport) */
  | "etsy-ledger"
  | "googleplay-earnings"
  | "appstore-finance"
  | "store-payout"
  /** Lieferung eines Dienstes über den REST-Import (#306), ins Bankkonto bzw. ins Konto eines Zahlungsdienstleisters */
  | "importvertrag"
  | "importvertrag-psp";

/** Exporte von Zahlungsdienstleistern: nur in ein Konto mit diesem Zweck importierbar */
export const PSP_FORMATS: StatementFormat[] = [
  "paypal-csv",
  "paypal-api",
  "stripe-csv",
  "stripe-api",
  "shopify-payments-csv",
  "ebay-csv",
  "ebay-api",
  "amazon-settlement",
  "etsy-csv",
  "etsy-ledger",
  "googleplay-earnings",
  "appstore-finance",
  "store-payout",
  "importvertrag-psp",
];

/**
 * Anbieter (Schlüssel wie `bank_accounts.provider`), von dem ein Export oder Abruf stammt: Er passt nur in ein Konto dieses
 * Anbieters. Ohne Eintrag prüft der Import nicht gegen den Anbieter: die Auszahlung eines App-Stores, die Haben selbst
 * anlegt, die Lieferung über den REST-Import (die Quelle ist am Konto gebunden) und die Amazon-Abrechnung, die ihren
 * Marktplatz selbst prüft.
 */
export const PSP_FORMAT_PROVIDER: Partial<Record<StatementFormat, PaymentProvider>> = {
  "paypal-csv": "paypal",
  "paypal-api": "paypal",
  "stripe-csv": "stripe",
  "stripe-api": "stripe",
  "shopify-payments-csv": "shopify",
  "ebay-csv": "ebay",
  "etsy-csv": "etsy",
  "etsy-ledger": "etsy",
  "googleplay-earnings": "googleplay",
  "appstore-finance": "appstore",
};

/** Ein Umsatz, wie er in der Datei steht. Eingänge positiv, Ausgänge negativ. */
export interface ParsedTransaction {
  /** YYYY-MM-DD */
  bookingDate: string;
  valueDate?: string;
  amount: Cents;
  currency: string;
  counterpartyName: string;
  counterpartyIban?: string;
  purpose: string;
  /**
   * Zweck, aus dem der Dubletten-Hash gebildet wird, wenn er vom gezeigten abweicht: Der Abruf von Stripe zeigt die Metadaten
   * der Zahlung, erkennt dieselbe Zeile des CSV-Exports aber an dessen Zweck wieder (`stripeStatement`). Fehlt er, gilt `purpose`.
   */
  hashPurpose?: string;
  /**
   * Betrag, aus dem der Dubletten-Hash gebildet wird, wenn er vom gebuchten abweicht: Bei einer umgerechneten Abrechnung (Amazon in
   * GBP, PLN, SEK) ist es der Betrag der Fremdwährung, damit ein später geänderter Kurs keine Dublette ergibt. Fehlt er, gilt `amount`.
   */
  hashAmount?: Cents;
  /** Buchungsart der Bank, z. B. "Überweisung", "Lastschrift" */
  type?: string;
  /** Referenz der Bank, falls vorhanden (CAMT AcctSvcrRef, EndToEndId) */
  bankReference?: string;
  /** Originale Enable-Banking-entry_reference, getrennt von der bisherigen bankReference. */
  entryReference?: string;
  /** Veränderliche transaction_id von Enable Banking; keine stabile Umsatzkennung. */
  providerTransactionId?: string;
  /** Position im Enable-Banking-Abruf vor der Sortierung des Auszugs. */
  providerRowIndex?: number;
  /**
   * Kennung des Auftraggebers (CAMT Refs/EndToEndId), auch wenn bankReference die Referenz der Bank trägt; bei einer
   * Sammelgutschrift ohne Einzelangaben die des eingereichten Sammlers (CAMT Btch/PmtInfId, #4079)
   */
  endToEndId?: string;
  /** SEPA-Lastschrift: Gläubiger-ID und Mandatsreferenz, falls die Datei sie nennt */
  creditorId?: string;
  mandateReference?: string;
  /** Laufende Nummer in der Datei, ab 0 */
  index: number;
}

export interface ParsedStatement {
  format: StatementFormat;
  /** Eigene IBAN, falls die Datei sie nennt (N26-CSV tut es nicht) */
  accountIban?: string;
  accountName?: string;
  currency: string;
  periodFrom?: string;
  periodTo?: string;
  /** Marktplatz der Datei, falls sie einen nennt (Amazon: `marketplace-name`, z. B. „Amazon.de“); dient dem Abgleich mit dem Konto */
  marketplace?: string;
  /** Nur Amazon: settlement-id der Abrechnung, für das Protokoll der Abrechnungen (#1947) */
  settlementId?: string;
  /** Saldo vor dem ersten bzw. nach dem letzten Umsatz, falls die Datei ihn nennt */
  openingBalance?: Cents;
  closingBalance?: Cents;
  /** Kontostand, wie ihn die Datei nennt, auch wenn er nicht zum Zeitraum passt */
  statedBalance?: { date: string; amount: Cents };
  transactions: ParsedTransaction[];
  warnings: string[];
}
