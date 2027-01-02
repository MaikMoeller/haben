import { type SQLWrapper, sql, type SQL } from "drizzle-orm";

/*
 * Zurückgenommene Übernahmen aus einem Fremdsystem (#3969). Die Rechnung bleibt gesperrt in `invoices`, was sie aufhebt, steht
 * in `invoice_withdrawals`. Sie war ein Erfassungsfehler und gilt von Anfang an nicht, auch zu einem früheren Stichtag. Wer
 * festgeschriebene Rechnungen auswertet, lässt sie aus; wer das Journal auswertet, sieht Buchung und Gegenbuchung am selben Tag.
 */
export const withdrawnIds = sql`select invoice_id from invoice_withdrawals`;

/** Bedingung: Die Übernahme dieser Rechnung ist nicht zurückgenommen */
export const invoiceNotWithdrawn = (invoiceId: SQLWrapper): SQL => sql`not exists (select 1 from invoice_withdrawals w where w.invoice_id = ${invoiceId})`;

/** In dieser Transaktion zurückgenommen: now() ist ihr Beginn und zugleich der Standardwert von created_at */
export const withdrawnNowIds = sql`select invoice_id from invoice_withdrawals where created_at = now()`;
