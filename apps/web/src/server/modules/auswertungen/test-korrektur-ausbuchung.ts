import { ACCOUNTS, type Kontenrahmen, type TaxShare } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { leeren, setupTestDb } from "../../test-db.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * Umgebung der Tests zur Rechnungskorrektur nach Skonto oder Forderungsausfall (#2121): Firma, Kunden, Geschäftskonto,
 * Entwürfe, die Suche nach der größten erlaubten Minderung und die Invarianten danach. Je Fall wird die größte Minderung
 * gesucht, mit genau diesem Betrag festgeschrieben und 1 Cent mehr abgewiesen. Danach muss je Steuersatz brutto
 * mindestens der ausgebuchte Anteil stehen und über alle Sätze mindestens der ausgebuchte Betrag (§ 17 Abs. 1, Abs. 2
 * Nr. 1 UStG: dasselbe Entgelt nicht zweimal mindern); das Journal folgt Rechnung, Korrekturen und Ausbuchung genau.
 */

export const actor = "test-user";

export type Zeile = { netto: number; satz: 1900 | 700 | 0; kost1Id?: string };

export interface Art {
  taxTreatment?: "regulaer" | "kleinunternehmer" | "reverse_charge";
  currency?: string;
  exchangeRate?: string;
  priceMode?: "netto" | "brutto";
  /** Rechnungsdatum; ohne Angabe der 01.09.2026 */
  datum?: string;
}

export interface Umgebung {
  sql: postgres.Sql;
  bank: typeof import("../bank/index.ts");
  invoices: typeof import("../rechnungen/index.ts");
  reports: typeof import("./index.ts");
  contactId: string;
  euContactId: string;
  kontoId: string;
  kr: Kontenrahmen;
  zaehler: number;
}

/** Hooks für eine describe-Gruppe: Datenbank, Module, Firma (SKR03, Soll), zwei Kunden und ein Geschäftskonto */
export function umgebung(): Umgebung {
  const u = { kr: "SKR03", zaehler: 0 } as Umgebung;
  beforeAll(async () => {
    u.sql = await setupTestDb();
    u.bank = await import("../bank/index.ts");
    u.invoices = await import("../rechnungen/index.ts");
    u.reports = await import("./index.ts");
  }, 60_000);
  afterAll(async () => {
    await u.sql?.end();
  });
  beforeEach(() => grundstand(u), 60_000);
  return u;
}

export async function grundstand(u: Umgebung) {
  await leeren(u.sql)`truncate year_closings, invoice_settlements, dunnings, journal_lines, journal_entries, allocations, write_offs, own_accounts,
    cash_entries, invoice_taxes, invoice_lines, invoices, invoice_number_counters, bank_transactions, bank_imports,
    bank_accounts, contact_versions, contacts, company cascade`;
  await u.sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban,
      versteuerung, kontenrahmen, payment_term_days)
    values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
            'DE123456789', 'BY', 'DE89370400440532013000', 'soll', 'SKR03', 14)`;
  u.kr = "SKR03";
  const contacts = await import("../stammdaten/index.ts");
  const base = { strasse: "Hafenstraße 5", email: "rechnung@nordwerk.example", iban: "", leitwegId: "", defaultFormat: null };
  u.contactId = (
    await contacts.createContact(actor, { ...base, kundennummer: "10001", name: "Nordwerk Software GmbH", plz: "20457", ort: "Hamburg", land: "DE", ustId: "" })
  ).id;
  u.euContactId = (
    await contacts.createContact(actor, { ...base, kundennummer: "10002", name: "Muster GmbH", plz: "1010", ort: "Wien", land: "AT", ustId: "ATU12345678" })
  ).id;
  const [konto] = await u.sql`insert into bank_accounts (name, iban, purpose) values ('Geschäftskonto', 'DE89370400440532013000', 'geschaeft') returning id`;
  u.kontoId = (konto as { id: string }).id;
}

export async function firma(
  u: Umgebung,
  input: { kontenrahmen: Kontenrahmen; versteuerung: "soll" | "ist"; rechtsform?: "einzelunternehmen" | "gmbh"; kleinunternehmer?: boolean },
) {
  u.kr = input.kontenrahmen;
  await u.sql`update company set kontenrahmen = ${input.kontenrahmen}, versteuerung = ${input.versteuerung},
    rechtsform = ${input.rechtsform ?? "einzelunternehmen"}, kleinunternehmer = ${input.kleinunternehmer ?? false}`;
}

/** Umsatz auf dem Geschäftskonto, wie aus dem Kontoauszug */
export async function umsatz(u: Umgebung, betrag: number, datum = "2026-10-01", gegenpartei = "Nordwerk Software GmbH"): Promise<string> {
  u.zaehler += 1;
  const [import_] = await u.sql`
    insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
    values (${u.kontoId}, ${`umsatz${u.zaehler}.csv`}, ${String(u.zaehler).padStart(64, "a")}, 'swan', 1, 0) returning id`;
  const [zeile] = await u.sql`
    insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, dedup_hash)
    values (${u.kontoId}, ${(import_ as { id: string }).id}, ${datum}, ${betrag}, ${gegenpartei}, ${`h${u.zaehler}`})
    returning id`;
  return (zeile as { id: string }).id;
}

export function draftInput(u: Umgebung, zeilen: Zeile[], art: Art) {
  const datum = art.datum ?? "2026-09-01";
  return {
    contactId: art.taxTreatment === "reverse_charge" ? u.euContactId : u.contactId,
    issueDate: datum,
    serviceFrom: datum,
    serviceTo: null,
    paymentTermDays: 14,
    format: "zugferd" as const,
    note: "",
    ...(art.taxTreatment ? { taxTreatment: art.taxTreatment } : {}),
    ...(art.priceMode ? { priceMode: art.priceMode } : {}),
    ...(art.currency ? { currency: art.currency, exchangeRate: art.exchangeRate } : {}),
    lines: zeilen
      .filter((z) => z.netto !== 0)
      .map((z) => ({ description: `Leistung ${z.satz}`, quantity: 1000, unit: "Psch." as const, unitPrice: z.netto, taxRate: z.satz, kost1Id: z.kost1Id })),
  };
}

export async function rechnung(u: Umgebung, zeilen: Zeile[], art: Art = {}) {
  const draft = await u.invoices.createDraft(actor, draftInput(u, zeilen, art));
  return u.invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
}

export async function korrekturEntwurf(u: Umgebung, original: string, zeilen: Zeile[], art: Art = {}) {
  return u.invoices.createDraft(actor, draftInput(u, zeilen, art), { kind: "korrektur", correctsId: original });
}

export async function korrektur(u: Umgebung, original: string, zeilen: Zeile[], art: Art = {}) {
  return u.invoices.finalizeInvoice(actor, (await korrekturEntwurf(u, original, zeilen, art)).id, kleinunternehmerStand);
}

/** Ob eine Korrektur über −c (Satz `satz`) in der Vorschau festschreibbar wäre; der Entwurf wird wieder gelöscht */
export async function erlaubt(u: Umgebung, original: string, satz: Zeile["satz"], c: number, art: Art = {}): Promise<boolean> {
  const draft = await korrekturEntwurf(u, original, [{ netto: -c, satz }], art);
  const gruende = await u.invoices.finalizeIssues(draft.id);
  await u.invoices.deleteDraft(actor, draft.id);
  return !gruende.some((g) => /ausgebucht|unter 0|Storno/.test(g));
}

/** Größte erlaubte Minderung zu `satz` per Binärsuche (die Regel ist monoton in c) */
export async function groessteMinderung(u: Umgebung, original: string, satz: Zeile["satz"], bis: number, art: Art = {}): Promise<number> {
  let lo = 0;
  let hi = bis;
  if (await erlaubt(u, original, satz, hi, art)) return hi;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await erlaubt(u, original, satz, mid, art)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Ausbuchung mit vorgegebenen Anteilen je Satz, die zusammen den Betrag ergeben: so, wie Haben sie bis #3906 bei offener
 * Korrektur gebucht hat. Nahm die Korrektur einen Satz ganz zurück, fehlte dessen Zeile.
 */
export async function alteAusbuchung(
  invoiceId: string,
  taxShares: TaxShare[],
  { kind = "skonto", date = "2026-10-05" }: { kind?: "skonto" | "forderungsausfall"; date?: string } = {},
) {
  const { bookWriteOff } = await import("../bank/index.ts");
  const { openBooks } = await import("../buchhaltung/index.ts");
  const { withActor } = await import("../../db/actor.ts");
  const amount = taxShares.reduce((summe, a) => summe + a.base + a.tax, 0);
  await withActor(actor, async (tx) => bookWriteOff(tx, await openBooks(tx), { kind, invoiceId, date, amount }, { taxShares }));
}

/** Gebuchte Anteile aller Ausbuchungen (Skonto, Forderungsausfall) einer Rechnung je Satz, wie in write_offs */
export async function gebuchteAnteile(u: Umgebung, id: string) {
  const rows = await u.sql<{ amount: number; tax_shares: TaxShare[] | null }[]>`
    select amount, tax_shares from write_offs where invoice_id = ${id} and kind in ('skonto', 'forderungsausfall')`;
  const shares = new Map<number, { base: number; tax: number }>();
  for (const row of rows) {
    for (const s of row.tax_shares ?? []) {
      const b = shares.get(s.rate) ?? { base: 0, tax: 0 };
      shares.set(s.rate, { base: b.base + s.base, tax: b.tax + s.tax });
    }
  }
  return { amount: rows.reduce((s, r) => s + Number(r.amount), 0), shares };
}

/** Netto und Steuer in Euro je Satz über Rechnung und festgeschriebene Korrekturen */
export async function stand(u: Umgebung, id: string): Promise<Map<number, { base: number; tax: number }>> {
  const rows = await u.sql<{ rate: number; base: string; tax: string }[]>`
    select t.rate, sum(t.base) as base, sum(t.tax) as tax from invoice_taxes t join invoices i on i.id = t.invoice_id
    where i.status = 'final' and (i.id = ${id} or (i.corrects_id = ${id} and i.kind = 'korrektur')) group by t.rate`;
  return new Map(rows.map((r) => [Number(r.rate), { base: Number(r.base), tax: Number(r.tax) }]));
}

export async function saldo(u: Umgebung, konten: string[]): Promise<number> {
  const [row] = await u.sql<{ s: string | null }[]>`select sum(credit - debit) as s from journal_lines where account in ${u.sql(konten)}`;
  return Number(row!.s ?? 0);
}

/** Abgleich Journal und Voranmeldung für September bis Dezember 2026 ohne Abweichung */
export async function ohneAbweichung(u: Umgebung) {
  for (const month of [9, 10, 11, 12]) {
    expect(
      (await u.reports.vatAbgleich({ year: 2026, month })).zeilen.filter((r) => r.journal !== r.quelle),
      `Monat ${month}`,
    ).toEqual([]);
  }
}

/**
 * Invarianten nach dem Festschreiben: je Satz brutto Stand ≥ Anteil, über alle Sätze ≥ ausgebucht. Das USt-Konto je
 * Satz trägt genau Stand minus Anteil (bei nur einer Rechnung im Journal), Erlöse abzüglich Schmälerungen bleiben ≥ 0.
 */
export async function pruefeInvarianten(u: Umgebung, id: string, art: Art = {}) {
  const { amount, shares } = await gebuchteAnteile(u, id);
  const s = await stand(u, id);
  for (const [rate, anteil] of shares) {
    const st = s.get(rate) ?? { base: 0, tax: 0 };
    expect(st.base + st.tax, `Brutto zu ${rate}`).toBeGreaterThanOrEqual(anteil.base + anteil.tax);
  }
  expect([...s.values()].reduce((sum, x) => sum + x.base + x.tax, 0)).toBeGreaterThanOrEqual(amount);
  const a = ACCOUNTS[u.kr];
  for (const rate of [1900, 700] as const) {
    const erwartet = (s.get(rate)?.tax ?? 0) - (shares.get(rate)?.tax ?? 0);
    expect(await saldo(u, [a.ust[rate], a.ustNichtFaellig[rate]]), `USt-Konto zu ${rate}`).toBe(erwartet);
  }
  const erloese =
    art.taxTreatment === "kleinunternehmer"
      ? [a.erloeseSonder.kleinunternehmer]
      : art.taxTreatment === "reverse_charge"
        ? [a.erloeseSonder.reverse_charge]
        : [a.erloese[1900], a.erloese[700]];
  expect(await saldo(u, [...erloese, a.skontiGewaehrt, a.forderungsverluste])).toBeGreaterThanOrEqual(0);
  if (art.taxTreatment !== "kleinunternehmer") await ohneAbweichung(u);
}

/** Größte Minderung festschreiben, 1 Cent mehr abweisen, Invarianten prüfen; gibt die Minderung zurück */
export async function grenzeUndInvarianten(u: Umgebung, id: string, satz: Zeile["satz"], bis: number, art: Art = {}): Promise<number> {
  const c = await groessteMinderung(u, id, satz, bis, art);
  if (c < bis) {
    const zuViel = await korrekturEntwurf(u, id, [{ netto: -(c + 1), satz }], art);
    await expect(u.invoices.finalizeInvoice(actor, zuViel.id, kleinunternehmerStand)).rejects.toThrow(/ausgebucht|unter 0/);
    await u.invoices.deleteDraft(actor, zuViel.id);
  }
  if (c > 0) await korrektur(u, id, [{ netto: -c, satz }], art);
  await pruefeInvarianten(u, id, art);
  return c;
}

/** Kleinster Rest R netto, dessen Brutto den Anteil deckt und zusammen mit `andere` den ausgebuchten Betrag */
export function kleinsterRest(anteil: { base: number; tax: number }, rate: number, betrag: number, andere = 0): number {
  for (let r = 0; ; r += 1) {
    const brutto = r + Math.round((r * rate) / 10_000);
    if (brutto >= anteil.base + anteil.tax && brutto + andere >= betrag) return r;
  }
}
