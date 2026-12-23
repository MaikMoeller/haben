import { z } from "zod";
import { StripeApiError, stripeHttp, type StripeClientOptions, type StripeHttp } from "./http.ts";

/** Angaben des Kunden am Charge (`ch_…`, bei SEPA und Wallets `py_…`), nicht an der Balance Transaction */
const chargeDetailsShape = {
  billing_details: z.looseObject({ name: z.string().nullish(), email: z.string().nullish() }).nullish(),
  receipt_email: z.string().nullish(),
  description: z.string().nullish(),
  /**
   * Eigene Angaben des Shops am Charge (https://docs.stripe.com/api/charges/object); Stripe kopiert die Metadaten des
   * Payment Intents einmal auf den Charge (https://docs.stripe.com/metadata)
   */
  metadata: z.record(z.string(), z.string()).nullish(),
  /** Stripe-Rechnung, zu der die Zahlung gehört: ID, aufgeklappt das Objekt */
  invoice: z.union([z.string(), z.looseObject({ id: z.string(), number: z.string().nullish() })]).nullish(),
};

const balanceTransactionSchema = z.looseObject({
  id: z.string(),
  /** Bruttobetrag in der kleinsten Einheit, mit Vorzeichen */
  amount: z.number().int(),
  /** Unix-Sekunden */
  created: z.number().int(),
  /** Kleingeschrieben, etwa „eur“ */
  currency: z.string(),
  description: z.string().nullish(),
  /** Einbehaltene Gebühr, positiv */
  fee: z.number().int(),
  net: z.number().int(),
  reporting_category: z.string().nullish(),
  /**
   * Zugehöriges Objekt (`ch_`, `re_`, `po_` …). Der Abruf klappt `source.charge` auf (`expand`); dann ist es das
   * Objekt, bei Erstattung und Streit mit der Zahlung, auf die es sich bezieht.
   */
  source: z
    .union([
      z.string(),
      z.looseObject({
        id: z.string(),
        ...chargeDetailsShape,
        charge: z
          .union([
            z.string(),
            z.looseObject({
              ...chargeDetailsShape,
              balance_transaction: z.union([z.string(), z.looseObject({ id: z.string() })]).nullish(),
            }),
          ])
          .nullish(),
      }),
    ])
    .nullish(),
  status: z.string().nullish(),
  type: z.string(),
});

/**
 * Balance Transaction mit `source` als ID und, bei Erstattung und Streit, der Balance Transaction der ursprünglichen
 * Zahlung (`relatedTransactionId`), sofern Stripe sie nennt.
 */
export interface StripeBalanceTransaction {
  id: string;
  /** Bruttobetrag in der kleinsten Einheit, mit Vorzeichen */
  amount: number;
  /** Unix-Sekunden */
  created: number;
  /** Kleingeschrieben, etwa „eur“ */
  currency: string;
  description?: string | null;
  /** Einbehaltene Gebühr, positiv */
  fee: number;
  net: number;
  reporting_category?: string | null;
  source?: string | null;
  status?: string | null;
  type: string;
  relatedTransactionId?: string;
  /** Aus dem Charge (bei Erstattung und Streit aus dem der ursprünglichen Zahlung): Name des Kunden, sonst seine E-Mail-Adresse */
  customerName?: string;
  /** Beschreibung des Charge, falls die Balance Transaction keine hat */
  chargeDescription?: string;
  /** Metadaten des Charge ohne leere Werte (etwa `invoice_number`); welche im Zweck stehen, wählt der Betreiber */
  metadata?: Record<string, string>;
  /** Nummer der Stripe-Rechnung, aufgeklappt, sonst ihre ID (`in_…`) */
  invoice?: string;
}

type ChargeDetails = {
  billing_details?: { name?: string | null; email?: string | null } | null;
  receipt_email?: string | null;
  description?: string | null;
  metadata?: Record<string, string> | null;
  invoice?: string | { id: string; number?: string | null } | null;
};

/** Kundenangaben aus einem aufgeklappten Charge; was fehlt, bleibt weg */
function chargeInfo(charge: ChargeDetails | null | undefined) {
  if (!charge) return {};
  const name = charge.billing_details?.name?.trim() || charge.billing_details?.email?.trim() || charge.receipt_email?.trim();
  const description = charge.description?.trim();
  const invoice = typeof charge.invoice === "object" && charge.invoice ? charge.invoice.number?.trim() || charge.invoice.id : charge.invoice || undefined;
  const metadata = Object.fromEntries(
    Object.entries(charge.metadata ?? {})
      .map(([key, value]) => [key, value.trim()] as const)
      .filter(([, value]) => value !== ""),
  );
  return {
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    ...(name ? { customerName: name } : {}),
    ...(description ? { chargeDescription: description } : {}),
    ...(invoice ? { invoice } : {}),
  };
}

function normalize(raw: z.infer<typeof balanceTransactionSchema>): StripeBalanceTransaction {
  const { source, ...rest } = raw;
  if (!source || typeof source === "string") return { ...rest, source: source ?? null };
  const charge = typeof source.charge === "object" && source.charge ? source.charge : null;
  const bt = charge?.balance_transaction;
  const related = typeof bt === "string" ? bt : bt?.id;
  // Zahlung: der Charge ist die Quelle selbst; Erstattung und Streit verweisen mit `charge` auf die Zahlung
  // Metadaten nur von einem Charge: dem aufgeklappten der Zahlung oder der Quelle, wenn sie selbst eine Zahlung ist (`ch_`,
  // `py_`). Eine Auszahlung, ein Transfer oder eine Erstattung ohne aufgeklappte Zahlung trägt eigene, andere Angaben.
  const istCharge = charge !== null || /^(ch|py)_/.test(source.id);
  const { metadata, ...angaben } = chargeInfo(charge ?? source);
  return {
    ...rest,
    source: source.id,
    ...angaben,
    ...(istCharge && metadata ? { metadata } : {}),
    ...(related ? { relatedTransactionId: related } : {}),
  };
}

const listSchema = z.looseObject({ data: z.array(balanceTransactionSchema), has_more: z.boolean() });
const accountSchema = z.looseObject({ id: z.string() });
const anyListSchema = z.looseObject({ data: z.array(z.unknown()) });

/** Was der Abruf aufklappt */
const EXPAND = ["data.source", "data.source.charge"];

const startOfDay = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000);

/** Lesender Client für die Balance Transactions von Stripe (https://docs.stripe.com/api/balance_transactions/list). */
export class StripeClient {
  readonly #http: StripeHttp;
  #ohneDetails = false;

  /** Der Schlüssel braucht Lesezugriff auf Balance und Konto */
  constructor(options: StripeClientOptions) {
    this.#http = stripeHttp(options);
  }

  /** ID des Kontos (`acct_…`), das zum Schlüssel gehört: die Kontokennung der Quellenbindung */
  async accountId(): Promise<string> {
    return (await this.#http.json("/v1/account", accountSchema)).id;
  }

  /**
   * Der letzte Abruf kam ohne Zahlungsdetails (Name des Kunden, Bezug von Erstattung und Streit), weil der Schlüssel das
   * Aufklappen von `source` nicht erlaubt (403). Die Umsätze selbst sind vollständig; nur diese Angaben fehlen.
   */
  get ohneZahlungsdetails(): boolean {
    return this.#ohneDetails;
  }

  /**
   * Alle Balance Transactions, deren `created` in den Tagen von `dateFrom` bis `dateTo` (UTC, einschließlich) liegt, über
   * alle Seiten. Erlaubt ein eingeschränkter Schlüssel das Aufklappen von `source` nicht (403), holt der Client sie ohne.
   */
  async balanceTransactions(dateFrom: string, dateTo: string): Promise<StripeBalanceTransaction[]> {
    this.#ohneDetails = false;
    try {
      return await this.#alle(dateFrom, dateTo, true);
    } catch (error) {
      if (!(error instanceof StripeApiError) || error.status !== 403) throw error;
      // Ohne Rechte am Guthaben scheitert auch dieser Anlauf mit 403 und die Meldung von Stripe erreicht den Aufrufer
      const result = await this.#alle(dateFrom, dateTo, false);
      this.#ohneDetails = true;
      return result;
    }
  }

  /**
   * Ob der Schlüssel Zahlungen lesen darf, ohne etwas abzurufen, das übernommen wird: die Liste der Zahlungen
   * (https://docs.stripe.com/api/charges/list), auch bei einem Konto ohne Bewegungen, und die jüngsten Balance Transactions
   * so aufgeklappt wie beim Abruf. `false` bei 403, andere Fehler gehen an den Aufrufer.
   */
  async darfZahlungenLesen(): Promise<boolean> {
    const query = new URLSearchParams({ limit: "100" });
    for (const feld of EXPAND) query.append("expand[]", feld);
    try {
      await this.#http.json("/v1/charges?limit=1", anyListSchema);
      await this.#http.json(`/v1/balance_transactions?${query}`, listSchema);
      return true;
    } catch (error) {
      if (error instanceof StripeApiError && error.status === 403) return false;
      throw error;
    }
  }

  async #alle(dateFrom: string, dateTo: string, details: boolean): Promise<StripeBalanceTransaction[]> {
    const query = new URLSearchParams({
      "created[gte]": String(startOfDay(dateFrom)),
      // Erste Sekunde nach dem letzten Tag, ausgeschlossen
      "created[lt]": String(startOfDay(dateTo) + 86_400),
    });
    // `source` klappt bei einer Zahlung den Charge mit Name, E-Mail und Beschreibung des Kunden auf, `source.charge`
    // bei Erstattung und Streit die Zahlung, auf die sie sich beziehen. Andere Arten haben keinen Charge.
    if (details) for (const feld of EXPAND) query.append("expand[]", feld);
    return (await this.#http.list("/v1/balance_transactions", query, balanceTransactionSchema)).map(normalize);
  }
}
