import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildCashVoucherPdf, type CashVoucher, cashVoucherPdfData } from "./cash-voucher.ts";
import { lesbar } from "./test-pdf.ts";

/* Eigenbeleg zu einer Kassenzeile (#3377). Alle Daten sind erfunden. */

const voucher: CashVoucher = {
  firma: { name: "Nordlicht Software GmbH", strasse: "Beispielweg 12", plz: "12345", ort: "Musterstadt" },
  number: 4,
  date: "2026-12-15",
  recordedOn: "2026-12-16",
  label: "Einzahlung auf die Bank",
  amount: -30_000,
  reason: "Tageseinnahmen eingezahlt",
  partner: "",
  stand: "2026-12-20",
};
const zeilen = (v: CashVoucher) => Object.fromEntries(cashVoucherPdfData(v).rows.map((r) => [r.label, r.value]));

describe("Eigenbeleg zur Kassenzeile (#3377)", () => {
  it("nennt Nummer, Datum, Betrag, Art und Anlass", () => {
    expect(zeilen(voucher)).toEqual({
      "Nummer im Kassenbuch": "4",
      Datum: "15.12.2026",
      Betrag: "300,00\u00a0€",
      Art: "Einzahlung auf die Bank (Geld aus der Kasse)",
      Anlass: "Tageseinnahmen eingezahlt",
      "Erfasst am": "16.12.2026",
    });
    expect(zeilen({ ...voucher, amount: 15_000, label: "Einlage" })).toMatchObject({ Betrag: "150,00\u00a0€", Art: "Einlage (Geld in die Kasse)" });
  });

  it("ohne Anlass bleibt eine Zeile zum Ausfüllen", () => {
    expect(zeilen({ ...voucher, reason: "" }).Anlass).toBeNull();
  });

  it("GbR: nennt den Gesellschafter", () => {
    expect(zeilen({ ...voucher, partner: "1 Erika Muster" })).toMatchObject({ Gesellschafter: "1 Erika Muster" });
  });

  it("ein Blatt mit Titel und Platz für die Unterschrift, auch mit langem Anlass, Emoji oder ohne Anlass", async () => {
    for (const reason of [voucher.reason, "", "🎄 Wechselgeld ".repeat(20)]) {
      const pdf = buildCashVoucherPdf({ ...voucher, reason });
      expect(await lesbar(pdf)).toMatchObject({ h1: ["Eigenbeleg"], fenstertitel: true });
      expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
    }
    expect(cashVoucherPdfData(voucher).signature).toEqual(["Ort, Datum", "Name", "Unterschrift"]);
  });
});
