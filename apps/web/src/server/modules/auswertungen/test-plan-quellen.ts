import type { PlanZeile } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { leeren, setupTestDb } from "../../test-db.ts";
import type { DauerbelegInput } from "../belege/index.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * Umgebung der Tests zu den bekannten Quellen des Plans (#1611): Firma, Dauerbelege, wiederkehrende Rechnungen, Anlagen,
 * Darlehen und Bankumsätze. Alle Daten sind erfunden. Datenbank und Module stehen erst nach `planUmgebung` bereit.
 */

type AssetInput = Parameters<typeof import("../buchhaltung/index.ts").createAsset>[1];
type DocumentInput = Parameters<typeof import("../belege/index.ts").updateDocument>[2];
export type RecurringInput = Parameters<typeof import("../rechnungen/index.ts").createRecurring>[1];

export let sql: postgres.Sql;
export let auswertungen: typeof import("./index.ts");
export let bank: typeof import("../bank/index.ts");
export let belege: typeof import("../belege/index.ts");
export let buchhaltung: typeof import("../buchhaltung/index.ts");
export let rechnungen: typeof import("../rechnungen/index.ts");
export let stammdaten: typeof import("../stammdaten/index.ts");

/** Heute, wie es das `vi.mock` der Testdatei meldet */
let uhr: { heute: string };

/** Hooks für eine describe-Gruppe: Datenbank, Module und vor jedem Test wieder der 20. Januar 2027 */
export function planUmgebung(uhrDerDatei: { heute: string }) {
  uhr = uhrDerDatei;
  beforeAll(async () => {
    sql = await setupTestDb();
    auswertungen = await import("./index.ts");
    bank = await import("../bank/index.ts");
    belege = await import("../belege/index.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
    rechnungen = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(() => {
    uhr.heute = "2027-01-20";
  });
}

export const actor = "test-user";
export const VORGABEN = { verteilung: "saisonal", regler: 0, reglerJeKostenart: {} } as const;
export const MONATE = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
const zaehler = { beleg: 0 };

export async function reset({ versteuerung = "ist", kontenrahmen = "SKR03", rechtsform = "einzelunternehmen", kleinunternehmer = false, beginn = 1 } = {}) {
  await leeren(
    sql,
  )`truncate business_plan_values, business_plans, accounting_transitions, year_closings, own_accounts, document_settlements, asset_depreciations, assets, allocations, loans,
    bank_transactions, bank_imports, bank_accounts, write_offs, journal_lines, journal_entries, document_splits, document_amounts, documents,
    recurring_documents, invoice_lines, invoices, recurring_invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
  await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                 rechtsform, kleinunternehmer, wirtschaftsjahr_beginn)
    values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010', 'DE123456789', 'BY',
            'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, ${rechtsform}, ${kleinunternehmer}, ${beginn})`;
}

export const datei = (inhalt: string) => ({ bytes: new TextEncoder().encode(`%PDF-1.4\n% ${inhalt}\n%%EOF\n`), filename: `${inhalt}.pdf` });

export const eingabe = (extra: Partial<DauerbelegInput>) =>
  ({
    ...{ name: "Büromiete", supplierName: "Hafen Immobilien", payment: "privat", taxShown: true, recurrence: "P1M", nextDate: "2027-01-04", endDate: null },
    amounts: [{ taxRate: 1900, net: 82_050, tax: 15_590, category: "miete" }],
    ...extra,
  }) as DauerbelegInput;

export const vertrag = (extra: Partial<DauerbelegInput> = {}) =>
  belege.createDauerbeleg(actor, eingabe({ nextDate: "2026-10-03", ...extra }), datei("Mietvertrag"));

/** Der Lauf legt die Belege bis heute an, danach sind alle gebucht */
export async function laufUndBuchen() {
  await belege.runDueDauerbelege(uhr.heute);
  for (const { id } of await sql`select id from documents where status = 'neu' order by document_date`) await belege.bookDocument(actor, id as string);
}

export async function beleg(datum: string, netto: number, lieferant: string, category: "miete" | "werbung" = "miete") {
  const { id } = await belege.uploadDocument(actor, datei(`Beleg ${++zaehler.beleg}`));
  await belege.updateDocument(actor, id, {
    ...{ supplierName: lieferant, supplierUstId: "", supplierContactId: null, invoiceNumber: `P${zaehler.beleg}`, documentDate: datum, dueDate: null },
    ...{ payment: "privat", note: "", reverseCharge: null },
    amounts: [{ taxRate: 1900, net: netto, tax: Math.round(netto * 0.19) }],
    positions: [{ category, taxRate: 1900, net: netto, ownAccountId: null, kost1Id: null, kost2Id: null, parentId: null }],
  } as DocumentInput);
  await belege.bookDocument(actor, id);
}

export async function umsatz(datum: string, betrag: number, gegenpartei = "Testbank", iban: string | null = null) {
  const [konto] = await sql`insert into bank_accounts (name, iban) values ('Geschäftskonto', 'DE12120300001234567890')
    on conflict (iban) do update set name = excluded.name returning id`;
  const schluessel = crypto.randomUUID();
  const [quelle] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
    values (${konto!.id}, 'a.csv', ${schluessel.replaceAll("-", "").repeat(2)}, 'swan', 1, 0) returning id`;
  const [tx] =
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, counterparty_iban, purpose, dedup_hash)
    values (${konto!.id}, ${quelle!.id}, ${datum}, ${betrag}, ${gegenpartei}, ${iban}, 'Zahlung', ${schluessel}) returning id`;
  return tx!.id as string;
}

export async function wartung(extra: Partial<RecurringInput> = {}) {
  const { id: contactId } = await stammdaten.createContact(actor, {
    ...{ kundennummer: "", name: "Nordwerk", strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE", email: "a@b.example" },
    ...{ ustId: "", iban: "", leitwegId: "", defaultFormat: null },
  });
  return rechnungen.createRecurring(actor, {
    ...{ name: "Wartung", active: true, contactId, format: "zugferd", paymentTermDays: 14, note: "", taxTreatment: "regulaer", exemptionReason: "" },
    lines: [{ description: "Wartung", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }],
    ...{ recurrence: "P3M", nextDate: "2026-03-10", endDate: null, servicePeriod: "keiner", mode: "entwurf" },
    ...extra,
  } as RecurringInput);
}

/** Lieferant mit Kontakt und der IBAN, an die man ihm zahlt */
export async function lieferant(name: string, bankverbindungen: { iban: string; bevorzugt: boolean }[]) {
  const { id } = await stammdaten.createContact(actor, {
    ...{ kundennummer: "", name, strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE", email: "a@b.example" },
    ...{ ustId: "", bankverbindungen, leitwegId: "", defaultFormat: null },
  });
  await sql`update contacts set is_supplier = true where id = ${id}`;
  return id;
}

/** Rechnungen der Vorlagen bis heute, festgeschrieben und am Rechnungstag bezahlt */
export async function rechnungslauf() {
  await rechnungen.runDueRecurring(uhr.heute, kleinunternehmerStand);
  for (const r of await sql`select id, issue_date::text as datum, gross from invoices where status = 'draft' order by issue_date`) {
    await rechnungen.finalizeInvoice(actor, r.id as string, kleinunternehmerStand);
    await bank.allocate(actor, {
      kind: "invoice",
      transactionId: await umsatz(r.datum as string, Number(r.gross)),
      invoiceId: r.id as string,
      amount: Number(r.gross),
    });
  }
}

export async function darlehen(openingBalance = 9_000_000) {
  const loanId = await bank.createLoan(actor, {
    ...{ name: "Hausbank", lender: "bank", term: "bis5", purpose: "betrieb", openingBalance, openingDate: "2025-12-31" },
  });
  for (const [monat, zins] of [
    ["10", 9_000],
    ["11", 8_000],
    ["12", 8_000],
  ] as const) {
    const transactionId = await umsatz(`2026-${monat}-15`, -50_000 - zins);
    await bank.allocateSplit(actor, {
      transactionId,
      parts: [
        { kind: "darlehen", amount: -50_000, darlehen: { loanId, part: "tilgung" } },
        { kind: "darlehen", amount: -zins, darlehen: { loanId, part: "zins" } },
      ],
    });
  }
  return loanId;
}

export const anlage = (extra: Record<string, unknown> = {}) =>
  buchhaltung.createAsset(actor, {
    ...{ name: "Drehbank", kind: "sonstiges", acquisitionDate: "2026-07-10", cost: 600_000, method: "linear", usefulLifeMonths: 120, note: "" },
    ...{ openingDate: null, openingBookValue: null, disposalDate: null, disposalWithdrawal: null },
    ...extra,
  } as unknown as AssetInput);

export const summe = (betraege: readonly (number | null)[]) => betraege.reduce<number>((s, b) => s + (b ?? 0), 0);
export const kurz = (zeilen: readonly PlanZeile[]) =>
  zeilen.map((z) => [z.kostenart, z.herkunft, z.bezeichnung, z.ausgenommen, summe(z.betraege)].filter((x) => x !== null && x !== "").join(" "));
export const vorschlag = async (jahr = 2027) => (await auswertungen.planVorschlagen(jahr, VORGABEN)).zeilen;

export const zaehlt = (zeilen: readonly PlanZeile[], art: string) => zeilen.filter((z) => z.kostenart === art && !z.ausgenommen);

export const dauerzeile = async () => (await vorschlag()).find((z) => z.herkunft === "dauerbeleg" && !z.ausgenommen);
