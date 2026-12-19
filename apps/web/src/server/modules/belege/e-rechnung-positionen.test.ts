import { computeInvoiceTotals, type Discount } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";
import { lautBelegGelesen } from "./laut-beleg.ts";

/*
 * Die Zeilen einer E-Rechnung (BG-25) werden Positionen (#1975): je Rechnungszeile eine Position mit Beschreibung,
 * statt einer je Steuersatz. Übernommen wird nur, was Haben auch buchen kann; sonst bleibt es beim bisherigen Weg.
 * Geprüft wird der Import bis in document_splits und die Buchung.
 */

describe.skipIf(!testDatabaseUrl)("Rechnungszeilen der E-Rechnung als Positionen (Postgres, #1975)", () => {
  let documents: typeof import("./index.ts");
  let dokumente: typeof import("@haben/dokumente");
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./index.ts");
    dokumente = await import("@haben/dokumente");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma() {
    await leeren(sql)`truncate document_cancellations, vat_returns, write_offs, allocations, cash_entries, asset_depreciations, assets,
      journal_lines, journal_entries, document_splits, document_amounts, documents, exchange_rates, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03', false)`;
  }

  /** Eine ZUGFeRD-Rechnung mit diesen Zeilen zu 19 % und optional einem Gesamtrabatt (BG-20) */
  async function zugferd(zeilen: { description: string; net: number }[], discount: Discount | null = null) {
    const lines = zeilen.map((zeile) => ({ description: zeile.description, quantity: 1000, unitPrice: zeile.net, taxRate: 1900 as const }));
    const dokument: import("@haben/dokumente").InvoiceDocument = {
      kind: "rechnung",
      format: "zugferd",
      number: `R-${++seq}`,
      issueDate: "2026-09-30",
      dueDate: "2026-10-14",
      paymentTermDays: 14,
      currency: "EUR",
      seller: {
        name: "Hetzner Online GmbH",
        strasse: "Industriestr. 25",
        plz: "91710",
        ort: "Gunzenhausen",
        land: "DE",
        email: "info@hetzner.example",
        ustId: "DE812871812",
        iban: "DE92760700120750007700",
      },
      buyer: { name: "Testfirma", strasse: "Musterstraße 1", plz: "93047", ort: "Regensburg", land: "DE", email: "a@b.example" },
      lines: lines.map((line, i) => ({ ...line, position: i + 1, unit: "Stk.", net: line.unitPrice })),
      ...(discount ? { discount } : {}),
      totals: computeInvoiceTotals(lines, "netto", discount),
    };
    const { pdf } = await dokumente.buildEInvoice(dokument);
    return pdf;
  }

  /** Die Positionen, wie sie im Beleg stehen, mit der Kategorie, die der Nutzer bestätigt */
  const ansehen = async (id: string) => (await documents.getDocument(id))!;

  it("drei Zeilen auf demselben Steuersatz ergeben drei Positionen mit Beschreibung und buchen", async () => {
    await firma();
    const pdf = await zugferd([
      { description: "Server CX22", net: 5000 },
      { description: "Speicher 2 TB", net: 4000 },
      { description: "Montage", net: 3000 },
    ]);
    const { id } = await documents.uploadDocument(actor, { bytes: pdf, filename: "zeilen.pdf" });
    const geladen = await ansehen(id);
    expect(geladen.document).toMatchObject({ extractedBy: "zugferd", extractionStatus: "fertig", extractionError: null });
    expect(geladen.positionen.map((p) => [p.description, p.net, p.taxRate])).toEqual([
      ["Server CX22", 5000, 1900],
      ["Speicher 2 TB", 4000, 1900],
      ["Montage", 3000, 1900],
    ]);
    // Zusammen wie auf dem Beleg, die Steuer des Satzes nach Netto auf die Zeilen verteilt
    expect(geladen.positionen.reduce((summe, p) => summe + p.net, 0)).toBe(12_000);
    expect(geladen.positionen.reduce((summe, p) => summe + p.tax, 0)).toBe(2_280);
    // Gesamt (BT-112) und Steuer je Satz bleiben als Werte „laut Beleg“ an der Auslesung, für die Markierung im Formular;
    // mit Zeilen gelesen zeigt das Formular die Positionen netto wie auf der Rechnung
    expect(lautBelegGelesen(geladen.document.extraction)).toEqual({ gesamt: 14_280, steuer: { 1900: 2_280 }, zeilen: true });

    // Die E-Rechnung bringt keine Kategorie mit; der Nutzer bestätigt sie für alle Zeilen
    await documents.updateDocument(actor, id, {
      supplierName: geladen.document.supplierName,
      supplierUstId: geladen.document.supplierUstId ?? "",
      invoiceNumber: geladen.document.invoiceNumber,
      documentDate: geladen.document.documentDate,
      dueDate: geladen.document.dueDate,
      payment: "bank",
      note: "",
      amounts: geladen.amounts.map((a) => ({ taxRate: a.taxRate as 1900, net: a.net, tax: a.tax })),
      positions: geladen.positionen.map((p) => ({
        category: "edv" as const,
        ownAccountId: null,
        taxRate: p.taxRate as 1900,
        net: p.net,
        description: p.description,
      })),
    });
    const bestaetigt = await ansehen(id);
    expect(bestaetigt.positionen.map((p) => p.description)).toEqual(["Server CX22", "Speicher 2 TB", "Montage"]);
    expect(documents.bookingIssues(bestaetigt.document, bestaetigt.amounts, today(), bestaetigt.positionen)).toEqual([]);
    await documents.bookDocument(actor, id);
    expect((await ansehen(id)).document).toMatchObject({ status: "gebucht", gross: 14_280 });
  }, 30_000);

  it("passen die Zeilen nicht zu den Summen (Gesamtrabatt), bleibt es bei einer Position je Steuersatz", async () => {
    await firma();
    const pdf = await zugferd(
      [
        { description: "Server CX22", net: 5000 },
        { description: "Montage", net: 3000 },
      ],
      { kind: "betrag", value: 800 },
    );
    const { id } = await documents.uploadDocument(actor, { bytes: pdf, filename: "rabatt.pdf" });
    const geladen = await ansehen(id);
    // Der Gesamtrabatt steht auf dem Beleg, nicht auf einer Zeile: 7.200 € netto zu 19 %
    expect(geladen.amounts.map((a) => [a.taxRate, a.net, a.tax])).toEqual([[1900, 7200, 1368]]);
    expect(geladen.positionen.map((p) => [p.description, p.net, p.tax])).toEqual([["", 7200, 1368]]);
    expect(geladen.document.extractionError).toContain("Rechnungszeilen");
  }, 30_000);
});
