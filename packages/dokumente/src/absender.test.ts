import { dunningAmounts } from "@haben/core";
import { describe, expect, it } from "vitest";
import { senderData } from "./anschrift.ts";
import { dunningPdfData } from "./dunning.ts";
import { deliveryNotePdfData } from "./order.ts";
import { pdfData } from "./pdf.ts";
import { sampleBuyer, sampleDocument, sampleSeller } from "./samples.ts";
import type { Seller } from "./types.ts";

/** Absender einer Marke (#245): E-Mail und Telefon des Profils statt der Firmendaten, dazu Marke und Website */
const marke: Seller = {
  ...sampleSeller,
  marke: "Mustermann Design",
  website: "www.mustermann-design.example",
  email: "hallo@mustermann-design.example",
  telefon: "+49 30 7654321",
  profil: { id: "8d0f6a4e-2c11-4c3e-9a55-3f1c2b7d9e01", name: "Design" },
};

describe("Absender im Feldvertrag (#245)", () => {
  it("nennt Firmenname, Marke und die Kontaktangaben des Profils", () => {
    expect(senderData(marke)).toEqual({
      name: "Erika Mustermann",
      brand: "Mustermann Design",
      email: "hallo@mustermann-design.example",
      phone: "+49 30 7654321",
      website: "www.mustermann-design.example",
    });
  });

  it("ohne Markenprofil: null für Marke, Website und fehlendes Telefon", () => {
    expect(senderData({ ...sampleSeller, telefon: undefined })).toEqual({
      name: "Erika Mustermann",
      brand: null,
      email: "rechnung@mustermann.example",
      phone: null,
      website: null,
    });
  });

  it("leere Angaben zählen wie fehlende", () => {
    expect(senderData({ ...sampleSeller, marke: " ", website: "", telefon: "" })).toMatchObject({ brand: null, phone: null, website: null });
  });

  it("steht in Rechnung, Lieferschein und Mahnung", () => {
    const rechnung = pdfData({ ...sampleDocument({}), seller: marke });
    const lieferschein = deliveryNotePdfData({
      reference: { kind: "rechnung", number: "2026-034", issueDate: "2026-10-02" },
      deliveryDate: "2026-10-01",
      date: "2026-10-01",
      seller: marke,
      buyer: sampleBuyer,
      lines: sampleDocument({}).lines,
    });
    const mahnung = dunningPdfData({
      level: 1,
      date: "2026-10-16",
      dueDate: "2026-10-26",
      seller: marke,
      buyer: sampleBuyer,
      invoice: { number: "2026-034", issueDate: "2026-09-02", dueDate: "2026-09-16", gross: 30000 },
      amounts: dunningAmounts({ open: 30000, dueDate: "2026-09-16", date: "2026-10-16", fee: 0, flatFee: false, interestRate: 0 }),
      intro: "Bitte zahlen.",
      closing: "Vielen Dank.",
      payments: [],
    });
    for (const data of [rechnung, lieferschein, mahnung]) expect(data.sender).toEqual(senderData(marke));
  });

  it("die Absenderzeile bleibt beim Firmennamen; die Marke steht im Logo oder über {marke} in der Fußzeile", () => {
    expect(pdfData({ ...sampleDocument({}), seller: marke }).senderLine).toBe("Erika Mustermann · Lindenstraße 12 · 10969 Berlin");
  });
});
