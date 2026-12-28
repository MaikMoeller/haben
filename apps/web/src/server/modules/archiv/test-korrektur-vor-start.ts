import { ACCOUNTS, kalenderjahr, WIRTSCHAFTSJAHR_KALENDERJAHR, wirtschaftsjahr } from "@haben/core";
import { buildEInvoice, type OrderReferences } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { leeren, setupTestDb } from "../../test-db.ts";
import type { StartInHaben } from "../rechnungen/index.ts";

/*
 * Storno oder Korrektur aus dem Fremdsystem zu einer Rechnung vor dem Start in Haben (#2911). Die Rechnung SHOP-1042 vom
 * 18. Dezember steht in den alten Büchern und ist dort bezahlt; Haben bucht ab dem 1. Januar (erste Buchung: eine Umbuchung zwischen den Privatkonten). Die
 * Korrektur SHOP-S-1042 vom 8. Januar mindert um 29,90 €, die Rückzahlung folgt am 9. Januar. Die Steuer mindert erst die
 * Rückzahlung, bei Soll wie bei Ist (UStAE 17.1 Abs. 2 Satz 3). Daten relativ zum laufenden Jahr wie in
 * rechnungen/kleinunternehmer-nach-wechsel.test.ts, weil „Regelbesteuerung ab“ nur zum 1. Januar des laufenden Jahres geht.
 */

export const m = {} as {
  sql: postgres.Sql;
  korrektur: typeof import("../rechnungen/index.ts");
  company: typeof import("../stammdaten/index.ts");
  guard: typeof import("../auswertungen/index.ts");
  contacts: typeof import("../stammdaten/index.ts");
  manual: typeof import("../buchhaltung/index.ts");
  bank: typeof import("../bank/index.ts");
  vat: typeof import("../umsatzsteuer/index.ts");
  reports: typeof import("../auswertungen/index.ts");
  foreign: typeof import("../rechnungen/index.ts");
  archiv: typeof import("./index.ts");
};
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
export const year = kalenderjahr(today);
export const start = wirtschaftsjahr(year, WIRTSCHAFTSJAHR_KALENDERJAHR)!.von;
export const rechnungsdatum = `${year - 1}-12-18`;
export const korrekturdatum = `${year}-01-08`;
const rueckzahlung = `${year}-01-09`;
export const actor = "test:korrektur-vor-start";
const iban = "DE89370400440532013000";
export const startInHaben: StartInHaben = async (q) => m.reports.startInHaben(q);

/** Hooks für eine describe-Gruppe: Datenbank und Module (in `m`), vor jedem Test leere Tabellen */
export function korrekturVorStartUmgebung() {
  beforeAll(async () => {
    m.sql = await setupTestDb();
    m.korrektur = await import("../rechnungen/index.ts");
    m.company = await import("../stammdaten/index.ts");
    m.guard = await import("../auswertungen/index.ts");
    m.contacts = await import("../stammdaten/index.ts");
    m.manual = await import("../buchhaltung/index.ts");
    m.bank = await import("../bank/index.ts");
    m.vat = await import("../umsatzsteuer/index.ts");
    m.reports = await import("../auswertungen/index.ts");
    m.foreign = await import("../rechnungen/index.ts");
    m.archiv = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await m.sql?.end();
  });

  beforeEach(async () => {
    await leeren(m.sql)`truncate write_offs, allocations, cash_entries, bank_transactions, bank_imports, bank_accounts, journal_lines,
      journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, inbox_outgoing, archive_files, vat_return_submissions, vat_returns,
      einrichtung, company, vat_frequencies, seals, audit_log, audit_chain cascade`;
  });
}

export type Firma = {
  kontenrahmen: "SKR03" | "SKR04";
  versteuerung: "ist" | "soll";
  kleinunternehmerBis?: boolean;
  ku?: boolean;
  kleinunternehmerAb?: boolean;
  eroeffnung?: boolean;
  startAm?: string;
};

/**
 * Firma (kleinunternehmerBis: bis zum Vorjahr, ku: durchgehend, kleinunternehmerAb: ab dem laufenden Jahr Kleinunternehmer),
 * Kunde und (wenn gewollt) die erste Buchung am 1. Januar als Start in Haben; gibt den Kunden zurück
 */
export async function firma({
  kontenrahmen,
  versteuerung,
  kleinunternehmerBis = false,
  ku = false,
  kleinunternehmerAb = false,
  eroeffnung = true,
  startAm = start,
}: Firma) {
  const input = m.company.companySchema.parse({
    ...(await m.company.loadCompany()),
    name: "Musterbetrieb Test",
    strasse: "Musterstraße 1",
    plz: "93047",
    ort: "Regensburg",
    email: "rechnung@example.com",
    steuernummer: "198/113/10010",
    bundesland: "BY",
    iban,
    // ku: in beiden Jahren Kleinunternehmer
    kleinunternehmer: kleinunternehmerBis || ku,
    kontenrahmen,
    versteuerung,
  });
  await m.guard.saveCompany(actor, input, today);
  // Bis Ende des Vorjahres Kleinunternehmer, ab 1. Januar regelbesteuert (#2772)
  if (kleinunternehmerBis) await m.guard.saveCompany(actor, { ...input, kleinunternehmer: false, regelbesteuerungAb: start }, today);
  // Erst regelbesteuert, dann Kleinunternehmer: gilt für das ganze laufende Jahr, das Vorjahr bleibt regelbesteuert (#2938)
  if (kleinunternehmerAb) await m.guard.saveCompany(actor, { ...input, kleinunternehmer: true }, today);
  const k = ACCOUNTS[kontenrahmen];
  if (eroeffnung)
    await m.manual.createManualEntry(
      actor,
      {
        date: startAm,
        description: "Erste Buchung in Haben",
        lines: [
          { account: k.privatentnahmen, debit: 1_00, credit: 0 },
          { account: k.privateinlagen, debit: 0, credit: 1_00 },
        ],
      },
      today,
    );
  const { id } = await m.contacts.createContact(actor, {
    kundennummer: "",
    name: "Musterkunde GmbH",
    strasse: "Beispielweg 2",
    plz: "93047",
    ort: "Regensburg",
    land: "DE",
    email: "kunde@example.com",
    ustId: "",
    iban: "",
    leitwegId: "",
    defaultFormat: null,
  });
  return id;
}

export type Zeile = { description: string; quantity: number; unit: string; unitPrice: number; taxRate: 0 | 700 | 1900 };
export const webdesign: Zeile = { description: "Webdesign Dezember", quantity: 1000, unit: "Psch.", unitPrice: 25_13, taxRate: 1900 };

/** Die Korrektur als ZUGFeRD aus dem Fremdsystem; Leistung im Dezember, Bezug auf SHOP-1042 (BT-25, BT-26) */
export async function datei(
  over: {
    lines?: Zeile[];
    kleinunternehmer?: boolean;
    corrects?: { number: string; issueDate: string };
    issueDate?: string;
    leistung?: [string, string];
    references?: OrderReferences;
  } = {},
) {
  const { pdf } = await buildEInvoice({
    ...sampleDocument({
      kind: "storno",
      number: "SHOP-S-1042",
      lines: over.lines ?? [webdesign],
      ...(over.kleinunternehmer ? { taxTreatment: "kleinunternehmer", exemptionReason: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet." } : {}),
    }),
    issueDate: over.issueDate ?? korrekturdatum,
    dueDate: over.issueDate ?? korrekturdatum,
    serviceFrom: over.leistung?.[0] ?? `${year - 1}-12-01`,
    serviceTo: over.leistung?.[1] ?? rechnungsdatum,
    corrects: over.corrects ?? { number: "SHOP-1042", issueDate: rechnungsdatum },
    ...(over.references ? { references: over.references } : {}),
  });
  return { bytes: pdf, filename: "SHOP-S-1042.pdf", mimeType: "application/pdf" };
}

export const uebernehmen = async (contactId: string, file: Awaited<ReturnType<typeof datei>>, issueDate = korrekturdatum) =>
  m.korrektur.adoptKorrekturVorStartFile(actor, { contactId, number: "SHOP-S-1042", issueDate, bezahlt: true }, file, startInHaben);

/** Rückzahlung an den Kunden über das Bankkonto, der Korrektur zugeordnet */
export async function zurueckzahlen(invoiceId: string, amount: number, d = rueckzahlung) {
  const deutsch = `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
  const purpose = `Erstattung SHOP-S-1042`;
  const euro = `-${Math.trunc(amount / 100)},${String(amount % 100).padStart(2, "0")}`;
  const csv =
    `"Girokonto";"${iban}"\n\n` +
    `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n` +
    `"${deutsch}";"${deutsch}";"Gebucht";"Musterbetrieb Test";"Musterkunde GmbH";"${purpose}";"Überweisung";"DE02120300000000202051";"${euro}";"";"";""\n`;
  await m.bank.importStatement(actor, { bytes: new TextEncoder().encode(csv), filename: `${d}.csv` }, null);
  const [transaction] = await m.sql`select id from bank_transactions where purpose = ${purpose}`;
  await m.bank.allocate(actor, { kind: "invoice", transactionId: transaction!.id, invoiceId, amount: -amount });
}

/** Salden ohne Bank und die erste Buchung auf den Privatkonten */
export async function salden(kontenrahmen: "SKR03" | "SKR04") {
  const k = ACCOUNTS[kontenrahmen];
  const ohne = new Set([k.bank, k.privatentnahmen, k.privateinlagen]);
  const rows = await m.sql`select account, sum(debit - credit)::int as saldo from journal_lines group by account having sum(debit - credit) <> 0 order by 1`;
  return Object.fromEntries(rows.filter((r) => !ohne.has(r.account)).map((r) => [r.account, r.saldo]));
}

/** Kennzahlen eines Monats, ohne Angabe Januar des laufenden Jahres */
export async function monat(jahr = year, month = 1) {
  const f = await m.vat.computeVatFigures({ year: jahr, month });
  expect.soft((await m.reports.vatAbgleich({ year: jahr, month })).zeilen.filter((z) => z.journal !== z.quelle)).toEqual([]);
  return { kz81: f.kz81, tax81: f.tax81, kz86: f.kz86, tax86: f.tax86, kz48: f.kz48 };
}

export async function integrity() {
  expect((await m.reports.checkIntegrity(wirtschaftsjahr(year + 1, WIRTSCHAFTSJAHR_KALENDERJAHR)!.von)).abgleich.abweichungen).toEqual([]);
  expect(await m.sql`select * from haben_integrity_problems(100)`).toEqual([]);
}
