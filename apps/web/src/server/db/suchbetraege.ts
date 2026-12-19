import type { CentRange } from "@haben/core";
import { and, eq, isNotNull, ne, or, sql } from "drizzle-orm";
import { amountIn } from "../../lib/search.ts";
import { db, schema } from "./index.ts";

const { documents, documentAmounts, exchangeRates, invoices, invoiceTaxes, quotes } = schema;

type BelegMitKurs = Pick<typeof invoices | typeof documents, "currency" | "exchangeRate" | "gross">;

// Ohne Kurs steht bei einem Fremdwährungsentwurf 0 in gross, obwohl noch kein Eurobetrag vorliegt.
const hatEurobetrag = (beleg: BelegMitKurs) => or(eq(beleg.currency, "EUR"), isNotNull(beleg.exchangeRate));
const bruttoEuro = (beleg: BelegMitKurs) => sql<number | null>`case when ${hatEurobetrag(beleg)} then ${beleg.gross} end`.mapWith(Number);

const rechnungOriginal = db
  .select({ brutto: sql`sum(${invoiceTaxes.originalBase} + coalesce(${invoiceTaxes.originalTax}, 0))` })
  .from(invoiceTaxes)
  .where(eq(invoiceTaxes.invoiceId, invoices.id));
const belegOriginal = db
  // Selbst berechnete Steuer, etwa bei Reverse Charge, gehört nicht zum Zahlbetrag auf dem Beleg.
  .select({
    brutto: sql`sum(${documentAmounts.originalNet} + case when ${documents.reverseCharge} is null then coalesce(${documentAmounts.originalTax}, 0) else 0 end)`,
  })
  .from(documentAmounts)
  .where(eq(documentAmounts.documentId, documents.id));

export const rechnungSuchbetraege = {
  suchBruttoEuro: bruttoEuro(invoices),
  suchBruttoFremd: sql<number | null>`case when ${invoices.currency} <> 'EUR' then (${rechnungOriginal}) end`.mapWith(Number),
};

export const belegSuchbetraege = {
  suchBruttoEuro: bruttoEuro(documents),
  // Gesperrte Fremdwährungsbelege vor #109 behalten das Originalbrutto in gross (Migration 0075).
  suchBruttoFremd: sql<number | null>`case when ${documents.currency} <> 'EUR' then
    coalesce((${belegOriginal}), case when ${documents.lockedAt} is not null and ${documents.exchangeRate} is null then ${documents.gross} end) end`.mapWith(
    Number,
  ),
};

// Angebote speichern keinen Kurs. Die Suche nimmt den vorhandenen Monatskurs nach derselben Datumsregel wie die Folgerechnung.
const angebotsMonat = sql`to_char(coalesce(${quotes.serviceTo}, ${quotes.serviceFrom}, ${quotes.issueDate}), 'YYYY-MM')`;
const angebotsBrutto = sql`${quotes.gross}::numeric`;
// Wie foreignToEuro: halbe Cent vom Nullpunkt weg runden, ohne gerundeten Zwischenwert.
const angebotsBruttoEuro = sql`sign(${angebotsBrutto}) * div(2 * abs(${angebotsBrutto}) + ${exchangeRates.rate}, 2 * ${exchangeRates.rate})`;
const angebotUmrechnung = db
  .select({ brutto: angebotsBruttoEuro })
  .from(exchangeRates)
  .where(and(eq(exchangeRates.currency, quotes.currency), eq(exchangeRates.month, angebotsMonat)));

export const angebotSuchbetraege = {
  suchBruttoEuro: sql<number | null>`case when ${quotes.currency} = 'EUR' then ${quotes.gross} else (${angebotUmrechnung}) end`.mapWith(Number),
  suchBruttoFremd: sql<number | null>`case when ${quotes.currency} <> 'EUR' then ${quotes.gross} end`.mapWith(Number),
};

// Gespeichertes Eurobrutto direkt vergleichen, ohne es aus Kurs oder Rechnungspositionen neu zu berechnen.
export const rechnungBetragPasst = (range: CentRange) =>
  or(and(hatEurobetrag(invoices), amountIn(invoices.gross, range)), amountIn(rechnungSuchbetraege.suchBruttoFremd, range));

export const belegBetragPasst = (range: CentRange) =>
  or(and(hatEurobetrag(documents), amountIn(documents.gross, range)), amountIn(belegSuchbetraege.suchBruttoFremd, range));

export const angebotBetragPasst = (range: CentRange) =>
  or(amountIn(quotes.gross, range), and(ne(quotes.currency, "EUR"), amountIn(angebotSuchbetraege.suchBruttoEuro, range)));
