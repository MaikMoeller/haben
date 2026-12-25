/*
 * Firma mit Lastschriftdatei und Auszügen für die Tests der Rücklastschriften in bank/ (lastschrift-abgleich.ts,
 * auto-ruecklastschrift.ts). Hier wie test-automatik.ts, weil das Festschreiben den Stand aus auswertungen/ braucht. Alles erfunden.
 */

import type postgres from "postgres";
import { leeren } from "../../test-db.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

const ACTOR = "test-user";
const ACCOUNT_IBAN = "DE89370400440532013000";

function lastschriftCsv(rows: string[][]) {
  const header = `"Girokonto";"DE89 3704 0044 0532 0130 00"\n""\n"Kontostand vom 20.11.2026:";"1.000,00 €"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  const body = rows.map((r) => r.map((c) => `"${c}"`).join(";")).join("\n");
  return new TextEncoder().encode(`﻿${header}${columns}${body}\n`);
}

/** Zeile des Auszugs: Lastschrifteinzug (`incoming`) oder Abgang */
export const auszugZeile = (date: string, purpose: string, amount: string, incoming: boolean) => [
  date,
  date,
  "Gebucht",
  incoming ? "SEPA Lastschrifteinzug" : "Testfirma",
  incoming ? "Testfirma" : "Nordwerk Software GmbH",
  purpose,
  incoming ? "Eingang" : "Ausgang",
  incoming ? "" : "DE02120300000000202051",
  amount,
  "",
  "",
  "",
];

/** Firma, Mandat, zwei Rechnungen (297,50 € und 119,00 €) und ihre Lastschriftdateien; `invoice` legt weitere an (netto in Cent) */
export async function lastschriftFirma(
  sql: postgres.Sql,
  kontenrahmen: "SKR03" | "SKR04",
  versteuerung: "ist" | "soll",
  beforeFile: (a: { id: string; number: string | null }) => Promise<void> = async () => {},
  /** Rechnungen je Lastschriftdatei, in der Reihenfolge, in der die Dateien entstehen */
  dateien: (a: string, b: string) => string[][] = (a, b) => [[a, b]],
) {
  const bank = await import("../bank/index.ts");
  const invoices = await import("../rechnungen/index.ts");
  const { createContact, createMandate } = await import("../stammdaten/index.ts");
  await leeren(sql)`truncate sepa_direct_debit_items, sepa_direct_debits, write_offs, allocations, bank_transactions, bank_imports, bank_accounts,
    journal_lines, journal_entries, invoice_lines, invoice_taxes, invoices, invoice_number_counters, sepa_mandate_files,
    sepa_mandate_revocations, sepa_mandates, contact_versions, contacts, company, vat_returns, annual_submissions, year_closings cascade`;
  await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, telefon, glaeubiger_id, kontenrahmen, versteuerung)
    values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
            ${ACCOUNT_IBAN}, 'COBADEFFXXX', 'Commerzbank', '0941 123456', 'DE98ZZZ09999999999', ${kontenrahmen}, ${versteuerung})`;
  const accountId = (await bank.createAccount(ACTOR, { name: "Geschäftskonto", iban: ACCOUNT_IBAN })).id;
  const contactId = (
    await createContact(ACTOR, {
      kundennummer: "",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "rechnung@nordwerk.example",
      ustId: "",
      iban: "DE02120300000000202051",
      leitwegId: "",
      defaultFormat: null,
    })
  ).id;
  const mandateId = await createMandate(
    ACTOR,
    contactId,
    {
      reference: "KD-1042-01",
      signedOn: "2026-10-01",
      scheme: "CORE",
      firstSequence: "FRST",
      debtorName: "Nordwerk Software GmbH",
      debtorIban: "DE02120300000000202051",
    },
    "2026-11-09",
  );
  const invoice = async (net: number) =>
    invoices.finalizeInvoice(
      ACTOR,
      (
        await invoices.createDraft(ACTOR, {
          contactId,
          issueDate: "2026-11-02",
          serviceFrom: null,
          serviceTo: null,
          paymentTermDays: 14,
          format: "zugferd",
          note: "",
          lines: [{ description: "Wartung", quantity: 1000, unit: "Monat", unitPrice: net, taxRate: 1900 }],
          paymentMethod: "lastschrift",
          sepaMandateId: mandateId,
        })
      ).id,
      kleinunternehmerStand,
    );
  const a = await invoice(25_000);
  const b = await invoice(10_000);
  await beforeFile(a);
  for (const invoiceIds of dateien(a.id, b.id)) {
    await bank.createDirectDebitFile(ACTOR, { bankAccountId: accountId, invoiceIds }, new Date("2026-11-09T08:00:00Z"));
  }
  return { a, b, mandateId, accountId, invoice };
}

export async function auszugImportieren(rows: string[][]) {
  const bank = await import("../bank/index.ts");
  await bank.importStatement(ACTOR, { bytes: lastschriftCsv(rows), filename: `${Math.random()}.csv` }, null);
}

/** Eine Sammelgutschrift ohne Einzelangaben als CAMT.053; `paymentInfoId` ist der Sammler, den die Bank in Btch nennt */
export async function sammelgutschriftImportieren(date: string, amount: string, paymentInfoId?: string) {
  const bank = await import("../bank/index.ts");
  const batch = paymentInfoId ? `<Btch><PmtInfId>${paymentInfoId}</PmtInfId></Btch>` : "";
  const xml = `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><Stmt><Id>1</Id><Acct><Id><IBAN>${ACCOUNT_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct><Ntry><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>${date}</Dt></BookgDt><NtryDtls>${batch}<TxDtls><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><BkTxCd><Prtry><Cd>NDDT+192+9999</Cd></Prtry></BkTxCd></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`;
  await bank.importStatement(ACTOR, { bytes: new TextEncoder().encode(xml), filename: `${date}.xml` }, null);
}
