import type postgres from "postgres";

export type Kontenrahmen = "SKR03" | "SKR04";

/** Konten je Kontenrahmen: Bank, Erlöse 19 %, Umsatzsteuer 19 %, Büromaterial, Vorsteuer 19 %, AfA, EDV-Anlage */
const KONTEN = {
  SKR03: { bank: "1200", erloese: "8400", ust: "1776", buero: "4930", vst: "1576", afa: "4830", edv: "0650" },
  SKR04: { bank: "1800", erloese: "4400", ust: "3806", buero: "6815", vst: "1406", afa: "6220", edv: "0690" },
} as const;

/**
 * Je versiegelter Art ein festgeschriebener Datensatz über die Trigger, mit Kindzeilen und PDF, wo die Art sie hat (für
 * siegel-dokumente.test.ts). Liefert die ID je Art; Arten, deren Tabelle es auf dem Stand der Migrationen noch nicht gibt
 * (migrate-siegel-dokumente.test.ts legt den Bestand vor 0480 an), fehlen.
 */
export async function bestandJeArt(sql: postgres.Sql, kontenrahmen: Kontenrahmen): Promise<Record<string, string>> {
  const k = KONTEN[kontenrahmen];
  await sql`insert into company (id, name, versteuerung, kontenrahmen) values (1, 'Testfirma', 'ist', ${kontenrahmen})
    on conflict (id) do update set kontenrahmen = excluded.kontenrahmen`;
  const [kontakt] = await sql`insert into contacts (name) values ('Kunde A') returning id`;

  const buchung = await sql.begin(async (tx) => {
    const [e] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
      values ('2026-03-10', 'Zahlung RE-2026-0001', 'manuell', gen_random_uuid(), ${kontenrahmen}) returning id`;
    await tx`insert into journal_lines (entry_id, account, debit, credit, basis)
      values (${e!.id}, ${k.bank}, 11900, 0, null), (${e!.id}, ${k.erloese}, 0, 10000, null), (${e!.id}, ${k.ust}, 0, 1900, 10000)`;
    await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
    return e!.id as string;
  });

  const [rechnung] = await sql`insert into invoices (contact_id, issue_date, due_date, net, tax, gross, pdf)
    values (${kontakt!.id}, '2026-03-01', '2026-03-15', 10000, 1900, 11900, ${Buffer.from("%PDF-1.7 Rechnung")}) returning id`;
  await sql`insert into invoice_lines (invoice_id, position, description, quantity, unit, unit_price, tax_rate, net)
    values (${rechnung!.id}, 1, 'Beratung', 1000, 'C62', 10000, 1900, 10000)`;
  await sql`insert into invoice_taxes (invoice_id, rate, base, tax) values (${rechnung!.id}, 1900, 10000, 1900)`;
  await sql`insert into invoice_attachments (invoice_id, filename, mime_type, sha256, size)
    values (${rechnung!.id}, 'anhang.pdf', 'application/pdf', ${"f".repeat(64)}, 10)`;
  await sql`update invoices set status = 'final', number = 'RE-2026-0001', number_year = 2026, number_counter = 1, locked_at = now()
    where id = ${rechnung!.id}`;

  const [beleg] = await sql`insert into documents (sha256, filename, mime_type, size, supplier_name, document_date, net, tax, gross)
    values (${"c".repeat(64)}, 'beleg.pdf', 'application/pdf', 1234, 'Lieferant B', '2026-03-05', 5000, 950, 5950) returning id`;
  await sql`insert into document_amounts (document_id, tax_rate, net, tax) values (${beleg!.id}, 1900, 5000, 950)`;
  await sql`insert into document_splits (document_id, position, category, tax_rate, net, tax)
    values (${beleg!.id}, 1, 'buero', 1900, 3000, 570), (${beleg!.id}, 2, 'buero', 1900, 2000, 380)`;
  await sql`update documents set status = 'gebucht', locked_at = now() where id = ${beleg!.id}`;

  const voranmeldung = await sql.begin(async (tx) => {
    const [v] = await tx`insert into vat_returns (year, month, kz81, kz66, kz83) values (2026, 3, 10000, 950, 950) returning id`;
    await tx`insert into vat_return_filings (vat_return_id, filed_on, transfer_ticket, kz83, filename, sha256, size)
      values (${v!.id}, '2026-04-10', 'et2026030000001', 950, 'protokoll.pdf', ${"8".repeat(64)}, 10)`;
    await tx`update vat_returns set status = 'sent', transfer_ticket = 'et2026030000001', sent_at = now(), locked_at = now() where id = ${v!.id}`;
    return v!.id as string;
  });

  const [kasse] = await sql`insert into cash_entries (number, date, amount, kind, text) values (1, '2026-03-02', 2000, 'einlage', 'Einlage') returning id`;

  const [konto] = await sql`insert into bank_accounts (name, iban) values ('Giro', 'DE02120300000000202051') returning id`;
  const [abruf] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
    values (${konto!.id}, 'umsatz.csv', ${"a".repeat(64)}, 'csv', 1, 0) returning id`;
  const [umsatz] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, dedup_hash)
    values (${konto!.id}, ${abruf!.id}, '2026-03-10', 11900, ${"b".repeat(64)}) returning id`;
  const [zuordnung] = await sql`insert into allocations (transaction_id, kind, invoice_id, amount)
    values (${umsatz!.id}, 'invoice', ${rechnung!.id}, 11900) returning id`;

  const auszug = await kontoauszug(sql, konto!.id, umsatz!.id);

  const [pauschale] = await sql`insert into pauschalen (art, date, description, details, amount, journal_entry_id)
    values ('fahrt', '2026-03-03', 'Fahrt zum Kunden', '{"km": 20}'::jsonb, 600, ${buchung}) returning id`;

  const [anlage] = await sql`insert into assets (name, kind, method, account, acquisition_date, cost, useful_life_months, special_depreciation)
    values ('Rechner', 'edv', 'linear', ${k.edv}, '2026-01-10', 120000, 36, '[{"year": 2026, "amount": 1000}, {"year": 2027, "amount": 500}]') returning id`;
  const [afa] = await sql`insert into asset_depreciations (asset_id, year, depreciation, entry_id)
    values (${anlage!.id}, 2026, 40000, ${buchung}) returning id`;

  const fahrzeugJahr = await gebuchtesFahrzeug(sql, buchung);

  const [storno] = await sql`insert into document_cancellations (document_id, date, journal_entry_id)
    values (${beleg!.id}, '2026-03-20', ${buchung}) returning id`;

  const [mitarbeiter] = await sql`insert into employees (personalnummer, vorname, nachname, geburtsdatum, art, monatsgehalt, eintritt)
    values (1, 'Erika', 'Muster', '1990-01-01', 'minijob', 50000, '2026-01-01') returning id`;
  const [lauf] = await sql`insert into payroll_runs (year, month, zahltag) values (2026, 3, '2026-03-28') returning id`;
  const [lohn] = await sql`insert into payslips (run_id, employee_id, year, month, zahltag, mitarbeiter, bestandteile, brutto, steuer_brutto,
      sv_brutto, pauschal_brutto, lohnsteuer, soli, kirchensteuer, sv_arbeitnehmer, sv_arbeitgeber, pauschsteuer, sv, netto, auszahlung,
      steuertage, sv_tage, stufe, gegenpruefen, pdf, sha256)
    values (${lauf!.id}, ${mitarbeiter!.id}, 2026, 3, '2026-03-28', '{"name": "Erika Muster"}', '[]', 50000, 50000, 50000, 0, 0, 0, 0, 0,
      15000, 1000, '{}', 50000, 50000, 30, 30, 'minijob', false, ${Buffer.from("%PDF-1.7 Lohn")}, ${"d".repeat(64)}) returning id`;
  await sql`update payslips set locked_at = now() where id = ${lohn!.id}`;
  const [lohnstorno] = await sql`insert into payslip_cancellations (payslip_id, date) values (${lohn!.id}, '2026-04-01') returning id`;

  const [angebot] = await sql`insert into quotes (issue_date, valid_until, net, tax, gross, pdf)
    values ('2026-01-10', '2026-02-10', 10000, 1900, 11900, ${Buffer.from("%PDF-1.7 Angebot")}) returning id`;
  await sql`insert into quote_lines (quote_id, position, description, quantity, unit, unit_price, tax_rate, net)
    values (${angebot!.id}, 1, 'Beratung', 1000, 'h', 10000, 1900, 10000)`;
  await sql`insert into quote_attachments (quote_id, filename, mime_type, sha256, size)
    values (${angebot!.id}, 'plan.pdf', 'application/pdf', ${"a".repeat(64)}, 10)`;
  await sql`update quotes set status = 'final', number = 'AN-2026-1', locked_at = now() where id = ${angebot!.id}`;

  return {
    journal_entries: buchung,
    invoices: rechnung!.id,
    documents: beleg!.id,
    vat_returns: voranmeldung,
    cash_entries: kasse!.id,
    allocations: zuordnung!.id,
    pauschalen: pauschale!.id,
    asset_depreciations: afa!.id,
    assets: anlage!.id,
    ...(fahrzeugJahr ? { leased_vehicle_years: fahrzeugJahr } : {}),
    document_cancellations: storno!.id,
    payslips: lohn!.id,
    payslip_cancellations: lohnstorno!.id,
    quotes: angebot!.id,
    ...auszug,
    ...(await fahrt(sql)),
    ...(await gebuchterPrivatanteil(sql, buchung)),
    ...(await ruecknahme(sql, kontakt!.id as string)),
  };
}

/** Zurückgenommene Übernahme aus einem Fremdsystem (#3969, ab der Migration fremdrechnung_ruecknahme_trigger) */
async function ruecknahme(sql: postgres.Sql, kontakt: string): Promise<Record<string, string>> {
  const [tabelle] = await sql<{ da: boolean }[]>`select to_regclass('invoice_withdrawals') is not null as da`;
  if (!tabelle!.da) return {};
  const [rechnung] = await sql`insert into invoices (contact_id, issue_date, due_date, net, tax, gross, external_source, external_id)
    values (${kontakt}, '2026-03-01', '2026-03-15', 10000, 1900, 11900, 'fremdsystem', 'EX-1') returning id`;
  await sql`update invoices set status = 'final', number = 'EX-1', locked_at = now() where id = ${rechnung!.id}`;
  const [zeile] = await sql`insert into invoice_withdrawals (invoice_id, reason) values (${rechnung!.id}, 'falscher Kunde') returning id`;
  return { invoice_withdrawals: zeile!.id as string };
}

/** Betriebliche Fahrt im Fahrtenbuch (#1092, ab der Migration fahrtenbuch_trigger) */
async function fahrt(sql: postgres.Sql): Promise<Record<string, string>> {
  const [tabelle] = await sql<{ da: boolean }[]>`select to_regclass('trips') is not null as da`;
  if (!tabelle!.da) return {};
  const [fahrzeug] = await sql`insert into vehicles (name, license_plate, assignment) values ('Kombi', 'XX-HB 123', 'privat') returning id`;
  const [zeile] = await sql`insert into trips (vehicle_id, kind, start_date, end_date, start_km, end_km, destination, detour, purpose, partner)
    values (${fahrzeug!.id}, 'betrieblich', '2026-03-03', '2026-03-04', 12000, 12180, 'Musterstadt', 'über Beispielheim', 'Workshop', 'Kunde A')
    returning id`;
  return { trips: zeile!.id as string };
}

/** Gebuchter Privatanteil nach dem Fahrtenbuch (#1092, ab der Migration fahrtenbuch_buchungen_trigger) */
async function gebuchterPrivatanteil(sql: postgres.Sql, buchung: string): Promise<Record<string, string>> {
  const [tabelle] = await sql<{ da: boolean }[]>`select to_regclass('trip_log_postings') is not null as da`;
  if (!tabelle!.da) return {};
  const [fahrzeug] = await sql`insert into vehicles (name, license_plate, assignment) values ('Transporter', 'XX-HB 124', 'betrieblich') returning id`;
  const [zeile] = await sql`insert into trip_log_postings (vehicle_id, year, month, business_km, total_km, running_with_vat, running_without_vat,
      leasing_with_vat, leasing_without_vat, depreciation, acquisition, cost_share, withdrawal, vat_base, vat, note, entry_id)
    values (${fahrzeug!.id}, 2026, 41, 8000, 10000, 400000, 100000, 0, 0, 150000, 180000, 10000, 130000, 116000, 22040, 'Kontenliste', ${buchung})
    returning id`;
  return { trip_log_postings: zeile!.id as string };
}

/** Gebuchte Privatnutzung eines geleasten Fahrzeugs (#3085, ab der Migration geleaste_fahrzeuge_trigger); das Ende liegt im Jahr und steht deshalb im Dokument */
async function gebuchtesFahrzeug(sql: postgres.Sql, buchung: string): Promise<string | null> {
  const [tabelle] = await sql<{ da: boolean }[]>`select to_regclass('leased_vehicle_years') is not null as da`;
  if (!tabelle!.da) return null;
  const [fahrzeug] = await sql`insert into leased_vehicles (name, list_price, drive, rate, vat, lease_start, lease_end)
    values ('Leasingwagen', 8000000, 'elektro', 25, true, '2026-02-01', '2026-11-30') returning id`;
  const [jahr] = await sql`insert into leased_vehicle_years (vehicle_id, year, private_use, private_use_vat, entry_id)
    values (${fahrzeug!.id}, 2026, 200000, 121600, ${buchung}) returning id`;
  return jahr!.id as string;
}

/** Festgeschriebener und stornierter Kontoauszug (#2546, ab der Migration bank_kontoauszuege_trigger) */
async function kontoauszug(sql: postgres.Sql, konto: string, umsatz: string): Promise<Record<string, string>> {
  const [tabelle] = await sql<{ da: boolean }[]>`select to_regclass('bank_statements') is not null as da`;
  if (!tabelle!.da) return {};
  const [auszug] = await sql`insert into bank_statements (bank_account_id, filename, sha256, mime_type, period_from, period_to, number,
      opening_balance, closing_balance, created_by)
    values (${konto}, 'auszug.pdf', ${"9".repeat(64)}, 'application/pdf', '2026-03-01', '2026-03-31', '3/2026', 0, 11900, 'test') returning id`;
  await sql`insert into bank_statement_transactions (statement_id, transaction_id) values (${auszug!.id}, ${umsatz})`;
  await sql`update bank_statements set locked_at = now() where id = ${auszug!.id}`;
  const [storno] = await sql`insert into bank_statement_cancellations (statement_id, created_by) values (${auszug!.id}, 'test') returning id`;
  return { bank_statements: auszug!.id as string, bank_statement_cancellations: storno!.id as string };
}
