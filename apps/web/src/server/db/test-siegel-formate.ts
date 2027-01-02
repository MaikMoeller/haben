import type postgres from "postgres";

/** Arten, die eine Migration nach 0480 mit ihrem ersten Format anlegt (geleaste_fahrzeuge_trigger: leased_vehicle_years, #3085;
 * bank_kontoauszuege_trigger: Kontoauszüge, #2546; fahrtenbuch_trigger und fahrtenbuch_buchungen_trigger: Fahrten und gebuchter
 * Privatanteil, #1092; fremdrechnung_ruecknahme_trigger: zurückgenommene Übernahmen, #3969) */
const SPAETERE_ARTEN = ["leased_vehicle_years", "bank_statements", "bank_statement_cancellations", "trips", "trip_log_postings", "invoice_withdrawals"];

/**
 * Für Tests, die die Einträge der Migrationen im Audit-Log zählen: wie viele Siegelformate 0480 vor dem Hinweis auf die
 * Umstellung der Siegel (seal_documents) anlegt und wie viele spätere Migrationen danach, je ein neues Format einer Art
 * (0483: invoices Format 2, #2828) oder eine neue Art.
 */
export async function siegelFormate(sql: postgres.Sql): Promise<{ formate: number; spaeter: number }> {
  const [row] = await sql<{ formate: number; spaeter: number }[]>`
    select count(*) filter (where format <= 1 and table_name <> all(${SPAETERE_ARTEN}))::int as formate,
           count(*) filter (where format > 1 or table_name = any(${SPAETERE_ARTEN}))::int as spaeter
      from seal_formats`;
  return row!;
}
