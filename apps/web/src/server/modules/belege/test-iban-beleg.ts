import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { leeren } from "../../test-db.ts";

/* Beleg aus einer E-Rechnung mit IBAN, sein Lieferant und die Überweisung dafür (#410, #915); Module erst laden, wenn die Test-Datenbank steht */

export const ACCOUNT_IBAN = "DE89370400440532013000";
/** IBAN in der E-Rechnung (BT-84 in cii-prefixes.xml) */
export const RECHNUNG_IBAN = "DE02120300000000202051";
export const KONTAKT_IBAN = "DE75512108001245126199";

const actor = "test-user";

export const einvoice = () => new TextEncoder().encode(readFileSync(new URL("../../../test-fixtures/erechnung/cii-prefixes.xml", import.meta.url), "utf8"));

export async function grundstand(sql: postgres.Sql): Promise<void> {
  await leeren(sql)`truncate document_iban_decisions, sepa_transfer_items, sepa_transfers, write_offs, allocations, bank_transactions, bank_imports,
    bank_accounts, journal_lines, journal_entries, document_amounts, documents, contact_versions, contacts, company cascade`;
  await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, bic, versteuerung, kontenrahmen)
    values (1, 'Müller & Söhne Design', 'Musterstraße 1', '93047', 'Regensburg', 'a@example.com', '198/113/10010', 'BY',
            ${ACCOUNT_IBAN}, 'COBADEFFXXX', 'ist', 'SKR03')`;
}

export const contactInput = (iban: string) => ({
  kundennummer: "",
  name: "Netzwerk Hosting GmbH",
  strasse: "",
  plz: "",
  ort: "",
  land: "DE",
  email: "",
  ustId: "",
  iban,
  leitwegId: "",
  defaultFormat: null,
  isCustomer: false,
  isSupplier: true,
});

/** Der Kontakt, wie ihn die Person im Dialog sieht */
export async function stand(id: string) {
  const { getContact } = await import("../stammdaten/index.ts");
  return { id, version: (await getContact(id))!.contact.version };
}

/** E-Rechnung mit IBAN DE0212…, gebucht, mit dem Kontakt als Lieferant */
export async function bookedEInvoice(contactId: string | null, bytes = einvoice()): Promise<string> {
  const documents = await import("./index.ts");
  const { id } = await documents.uploadDocument(actor, { bytes, filename: "RE-2026-0815.xml" });
  const amounts = [
    { taxRate: 1900, net: 15_432, tax: 2_932 },
    { taxRate: 700, net: 2_990, tax: 209 },
  ];
  await documents.updateDocument(actor, id, {
    supplierName: "Netzwerk Hosting GmbH",
    supplierUstId: "DE987654328",
    supplierContactId: contactId,
    invoiceNumber: "RE-2026/0815",
    documentDate: "2026-09-15",
    dueDate: "2026-09-29",
    payment: "bank",
    note: "",
    amounts,
    positions: amounts.map(({ taxRate, net }) => ({ category: "software", taxRate, net })),
  });
  await documents.bookDocument(actor, id);
  return id;
}

/** Der Beleg, wie er unter Überweisungen steht */
export async function candidate(id: string) {
  const { transferCandidates } = await import("../bank/index.ts");
  return (await transferCandidates()).find((c) => c.documentId === id)!;
}

/** SEPA-Datei nur für diesen Beleg, vom Geschäftskonto */
export async function transfer(documentId: string) {
  const { createAccount, createSepaTransfer } = await import("../bank/index.ts");
  const { id: bankAccountId } = await createAccount(actor, { name: "Geschäftskonto", iban: ACCOUNT_IBAN });
  const items = [{ documentId, skonto: false }];
  return createSepaTransfer(actor, { bankAccountId, executionDate: "2026-09-17", items }, new Date("2026-09-16T08:00:00Z"));
}
