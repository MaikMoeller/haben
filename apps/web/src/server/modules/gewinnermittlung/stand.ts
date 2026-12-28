import { sql, type SQL } from "drizzle-orm";
import type { Db, Tx } from "../../db/index.ts";

/** Der Entwurf gilt nur für den geprüften Buchungs-, Nebenbuch- und Einstellungsstand. */
export async function buchungsstand(q: Db | Tx): Promise<string> {
  const tabellen = [
    "journal_entries",
    "bank_transactions",
    "bank_imports",
    "bank_opening_balances",
    "bank_accounts",
    "assets",
    "asset_additions",
    "asset_depreciations",
    // Privatnutzung gemieteter und geleaster Fahrzeuge zählt wie die von Anlagen (#3085)
    "leased_vehicles",
    "leased_vehicle_years",
    "company",
    "cash_entries",
    "invoices",
    "invoice_lines",
    "invoice_taxes",
    "iab_abzuege",
    "iab_zuordnungen",
    "own_accounts",
    "vat_returns",
    "audit_log",
    "documents",
    "document_amounts",
    "allocations",
    "invoice_settlements",
    "document_settlements",
    "write_offs",
    "annual_submissions",
    "year_closings",
  ];
  // PDF/XML nicht erneut in JSON umwandeln: ihre festgeschriebenen Datensätze sind geschützt, Stammdaten und Beträge reichen hier.
  const projektion: Record<string, SQL> = {
    invoices: sql`jsonb_build_array(t.id,t.status,t.updated_at,t.locked_at,t.net,t.tax,t.gross,t.issue_date,t.service_date,t.variant,t.advance_type,t.advance_accounting,t.corrects_id)`,
    documents: sql`jsonb_build_array(t.id,t.status,t.updated_at,t.document_date,t.net,t.tax,t.gross,t.category,t.payment)`,
    annual_submissions: sql`jsonb_build_array(t.id,t.form,t.year,t.kind,t.ok,t.corrects_id)`,
    vat_returns: sql`jsonb_build_array(t.id,t.year,t.month,t.status,t.updated_at)`,
    audit_log: sql`jsonb_build_array(t.seq,t.at,t.new_value)`,
  };
  const teile = tabellen.map(
    (t) =>
      sql`select ${t} || ':' || encode(sha256(convert_to((${projektion[t] ?? sql`to_jsonb(t)`})::text,'UTF8')),'hex') as zeile from ${sql.identifier(t)} t ${t === "audit_log" ? sql`where t.table_name = 'company'` : sql``}`,
  );
  const rows = await q.execute<{ digest: string }>(
    sql`select encode(sha256(convert_to(coalesce(string_agg(zeile, '' order by zeile), ''), 'UTF8')), 'hex') as digest from (${sql.join(teile, sql` union all `)}) stand`,
  );
  return rows[0]!.digest;
}
