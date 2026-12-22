import type { CentRange } from "@haben/core";
import { and, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { amountIn } from "../../lib/search.ts";
import { db, schema } from "./index.ts";

const { documents, documentAmounts, exchangeRates, invoices, invoiceTaxes, quotes } = schema;

type BelegMitKurs = Pick<typeof invoices | typeof documents, "currency" | "exchangeRate" | "gross">;

// Ohne Kurs steht bei einem Fremdwährungsentwurf 0 in gross, obwohl noch kein Eurobetrag vorliegt.
const hatEurobetrag = (beleg: BelegMitKurs) => or(eq(beleg.currency, "EUR"), isNotNull(beleg.exchangeRate));
const bruttoEuro = (beleg: BelegMitKurs) => sql<number | null>`case when ${hatEurobetrag(beleg)} then ${beleg.gross} end`.mapWith(Number);

// Ohne db: Die Listenfelder entstehen schon beim Laden des Moduls, auch wenn ein Test die Datenbank ersetzt.
const unterabfrage = new QueryBuilder();

const rechnungOriginal = unterabfrage
  .select({ brutto: sql`sum(${invoiceTaxes.originalBase} + coalesce(${invoiceTaxes.originalTax}, 0))` })
  .from(invoiceTaxes)
  .where(eq(invoiceTaxes.invoiceId, invoices.id));
const belegOriginal = unterabfrage
  //Selbst berechnete Steuer, etwa bei Reverse Charge, gehört nicht zum Zahlbetrag auf dem Beleg.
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
const angebotUmrechnung = unterabfrage
  .select({ brutto: angebotsBruttoEuro })
  .from(exchangeRates)
  .where(and(eq(exchangeRates.currency, quotes.currency), eq(exchangeRates.month, angebotsMonat)));

export const angebotSuchbetraege = {
  suchBruttoEuro: sql<number | null>`case when ${quotes.currency} = 'EUR' then ${quotes.gross} else (${angebotUmrechnung}) end`.mapWith(Number),
  suchBruttoFremd: sql<number | null>`case when ${quotes.currency} <> 'EUR' then ${quotes.gross} end`.mapWith(Number),
};

/*
 * Schnellsuche: je Bereich zwei Bedingungen. `…GrossPasst` vergleicht die Spalte gross über ihren Index und darf im OR
 * der Feldsuche stehen. `…ZweitbetragPasst` rechnet je Zeile und gehört in einen eigenen Teil von inEinerVon: Im OR
 * läse PostgreSQL jede Zeile der Tabelle.
 */
export const rechnungGrossPasst = (range: CentRange) => and(hatEurobetrag(invoices), amountIn(invoices.gross, range));
export const rechnungZweitbetragPasst = (range: CentRange) =>
  and(
    inArray(invoices.id, db.select({ id: invoiceTaxes.invoiceId }).from(invoiceTaxes).where(isNotNull(invoiceTaxes.originalBase))),
    amountIn(rechnungSuchbetraege.suchBruttoFremd, range),
  );

// Gesperrte Belege ohne Kurs (vor #109) tragen in gross das Originalbrutto.
export const belegGrossPasst = (range: CentRange) => and(or(hatEurobetrag(documents), isNotNull(documents.lockedAt)), amountIn(documents.gross, range));
export const belegZweitbetragPasst = (range: CentRange) =>
  and(
    inArray(documents.id, db.select({ id: documentAmounts.documentId }).from(documentAmounts).where(isNotNull(documentAmounts.originalNet))),
    amountIn(belegSuchbetraege.suchBruttoFremd, range),
  );

export const angebotGrossPasst = (range: CentRange) => amountIn(quotes.gross, range);
export const angebotZweitbetragPasst = (range: CentRange) => and(ne(quotes.currency, "EUR"), amountIn(angebotSuchbetraege.suchBruttoEuro, range));
