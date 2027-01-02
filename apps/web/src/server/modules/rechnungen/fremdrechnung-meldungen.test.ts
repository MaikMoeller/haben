import type { IncomingInvoice } from "@haben/dokumente";
import { describe, expect, it } from "vitest";
import type { AdoptInput } from "./fremdrechnung-eingabe.ts";
import { xmlMismatch } from "./fremdrechnung-xml.ts";
import { cancellationMismatch } from "./fremdstorno-pruefung.ts";

/* #3293: Meldungen beim Hochladen nennen Daten als TT.MM.JJJJ */
const xml = (over: Partial<IncomingInvoice> = {}) =>
  ({
    isCreditNote: true,
    currency: "EUR",
    number: "SHOP-S1",
    issueDate: "2026-01-08",
    precedingInvoices: [{ number: "SHOP-R1", issueDate: "2025-12-18" }],
    taxes: [{ rate: 1900, category: "S", base: -1000, tax: -190 }],
    gross: -1190,
    ...over,
  }) as IncomingInvoice;

const original = { number: "SHOP-R1", issueDate: "2025-12-17", taxes: [{ rate: 1900, base: 1000, tax: 190 }] };

describe("Daten in den Meldungen zu hochgeladenen Ausgangsrechnungen", () => {
  it("Storno mit anderem Datum als bestätigt", () => {
    expect(cancellationMismatch(xml(), original, { number: "SHOP-S1", issueDate: "2026-01-09" })).toBe("Datum 08.01.2026 statt 09.01.2026");
  });

  it("Storno, das die Rechnung mit anderem Datum nennt (BT-26)", () => {
    expect(cancellationMismatch(xml(), original, { number: "SHOP-S1", issueDate: "2026-01-08" })).toBe(
      "sie nennt die Rechnung SHOP-R1 vom 18.12.2025 statt vom 17.12.2025 (BT-26)",
    );
  });

  it("Rechnung, deren E-Rechnung ein anderes Datum trägt", () => {
    const input = { number: "SHOP-S1", issueDate: "2026-01-09" } as AdoptInput;
    expect(xmlMismatch(xml(), input)).toBe("Rechnungsdatum 08.01.2026 statt 09.01.2026");
  });
});
