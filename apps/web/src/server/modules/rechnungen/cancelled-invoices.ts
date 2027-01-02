import { sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { withdrawnIds } from "../../db/invoice-withdrawn.ts";

/** Festgeschriebene Rechnungen, die eine Stornorechnung aufhebt oder deren Übernahme zurückgenommen ist */
export const cancelledIds = sql`select corrects_id from invoices where kind = 'storno' and status = 'final' and corrects_id is not null
  union all ${withdrawnIds}`;

/**
 * Ob die Spalte auf eine Rechnung zeigt, die gilt: Entwurf oder festgeschrieben und nicht storniert. Danach sind
 * Zeiteinträge (#417) und Weiterberechnungen (#1519) abgerechnet, sonst offen.
 */
export const onValidInvoice = (invoiceId: PgColumn) => sql<boolean>`(${invoiceId} is not null and ${invoiceId} not in (${cancelledIds}))`;

/**
 * Dieselbe Menge im Abschlussstand (#1110): nur Stornos, die es am Stichtag schon gab. Ein Storno im Folgejahr
 * nimmt die Forderung zum 31.12. nicht weg — sie war an diesem Tag offen.
 */
export const cancelledIdsUpTo = (bis: string) => sql`select corrects_id from invoices
  where kind = 'storno' and status = 'final' and corrects_id is not null and issue_date <= ${bis}
  union all ${withdrawnIds}`;
