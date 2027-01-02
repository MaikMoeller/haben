import type { IncomingInvoice } from "@haben/dokumente";
import { describe, expect, it } from "vitest";
import { behandlungDerKorrektur, korrekturVorStartProblem, rechnungDerKorrektur } from "./fremdkorrektur-pruefung.ts";

/*
 * Korrektur aus dem Fremdsystem zu einer Rechnung vor dem Start in Haben (#2911), ohne Datenbank: Ein Shop storniert am
 * 08.01.2026 die Rechnung SHOP-1042 vom 18.12.2025 über 29,90 €; Haben startet am 01.01.2026.
 */
const start = "2026-01-01";
const xml = (over: Partial<IncomingInvoice> = {}) =>
  ({
    isCreditNote: true,
    rounding: 0,
    currency: "EUR",
    number: "SHOP-S-1042",
    issueDate: "2026-01-08",
    precedingInvoices: [{ number: "SHOP-1042", issueDate: "2025-12-18" }],
    taxes: [{ rate: 1900, category: "S", base: -2513, tax: -477 }],
    gross: -2990,
    ...over,
  }) as IncomingInvoice;

describe("Korrektur zu einer Rechnung vor dem Start prüfen", () => {
  it("nimmt das volle Storno, eine Teilgutschrift und eine Korrektur mit negativem Betrag", () => {
    expect(korrekturVorStartProblem(xml(), start)).toBeNull();
    expect(korrekturVorStartProblem(xml({ taxes: [{ rate: 1900, category: "S", base: -1000, tax: -190 }], gross: -1190 }), start)).toBeNull();
    expect(korrekturVorStartProblem(xml({ isCreditNote: false }), start)).toBeNull();
    expect(korrekturVorStartProblem(xml(), start, { number: "SHOP-S-1042", issueDate: "2026-01-08" })).toBeNull();
  });

  it("nimmt § 19 UStG (Kategorie E) und regulär zu 19, 7 und 0 %", () => {
    const ku = xml({ taxes: [{ rate: 0, category: "E", base: -2990, tax: 0 }] });
    expect(korrekturVorStartProblem(ku, start)).toBeNull();
    expect(behandlungDerKorrektur(ku)).toBe("kleinunternehmer");
    expect(behandlungDerKorrektur(xml())).toBe("regulaer");
    const gemischt = xml({
      taxes: [
        { rate: 1900, category: "S", base: -1000, tax: -190 },
        { rate: 700, category: "S", base: -1000, tax: -70 },
        { rate: 0, category: "Z", base: -500, tax: 0 },
      ],
      gross: -2760,
    });
    expect(korrekturVorStartProblem(gemischt, start)).toBeNull();
    expect(behandlungDerKorrektur(gemischt)).toBe("regulaer");
  });

  it("braucht genau eine Rechnung mit Datum (BT-25, BT-26)", () => {
    expect(rechnungDerKorrektur(xml())).toEqual({ number: "SHOP-1042", issueDate: "2025-12-18" });
    expect(korrekturVorStartProblem(xml({ precedingInvoices: undefined }), start)).toMatch(/keine Rechnung \(BT-25\)/);
    expect(korrekturVorStartProblem(xml({ precedingInvoices: [{ number: "SHOP-1042" }] }), start)).toMatch(/kein Datum der Rechnung SHOP-1042 \(BT-26\)/);
    expect(
      korrekturVorStartProblem(
        xml({
          precedingInvoices: [
            { number: "SHOP-1042", issueDate: "2025-12-18" },
            { number: "SHOP-1043", issueDate: "2025-12-19" },
          ],
        }),
        start,
      ),
    ).toMatch(/mehrere Rechnungen/);
  });

  it("lehnt ab, wenn die Rechnung ab dem Start liegt, die Korrektur davor oder es noch keinen Start gibt", () => {
    // Am Starttag selbst gehört die Rechnung schon nach Haben
    expect(korrekturVorStartProblem(xml({ precedingInvoices: [{ number: "SHOP-1042", issueDate: start }] }), start)).toMatch(
      /liegt nicht vor dem Start in Haben \(01\.01\.2026\); übernimm zuerst die Rechnung/,
    );
    expect(korrekturVorStartProblem(xml(), "2025-12-18")).toMatch(/liegt nicht vor dem Start/);
    expect(korrekturVorStartProblem(xml(), "2026-01-09")).toMatch(/Korrektur vom 08\.01\.2026 liegt vor dem Start.*alten Bücher/);
    expect(korrekturVorStartProblem(xml({ issueDate: "2025-12-31" }), start)).toMatch(/liegt vor dem Start in Haben/);
    expect(korrekturVorStartProblem(xml(), null)).toMatch(/noch nichts gebucht/);
  });

  it("lehnt Erhöhungen, Fremdwährung, fremde Sätze und Kategorien und abweichende Angaben ab", () => {
    expect(korrekturVorStartProblem(xml({ isCreditNote: false, gross: 2990, taxes: [{ rate: 1900, category: "S", base: 2513, tax: 477 }] }), start)).toMatch(
      /weder Gutschrift noch Korrektur/,
    );
    // Eine Gutschrift, die einen Satz mindert und einen anderen erhöht, ist keine reine Minderung
    expect(
      korrekturVorStartProblem(
        xml({
          taxes: [
            { rate: 1900, category: "S", base: -2000, tax: -380 },
            { rate: 700, category: "S", base: 1000, tax: 70 },
          ],
          gross: -1310,
        }),
        start,
      ),
    ).toMatch(/nur Minderungen/);
    expect(korrekturVorStartProblem(xml({ currency: "USD" }), start)).toMatch(/USD/);
    expect(korrekturVorStartProblem(xml({ taxes: [{ rate: 1600, category: "S", base: -2513, tax: -402 }], gross: -2915 }), start)).toMatch(/Steuersätze/);
    expect(korrekturVorStartProblem(xml({ taxes: [{ rate: 0, category: "AE", base: -2513, tax: 0 }], gross: -2513 }), start)).toMatch(/Steuerkategorie AE/);
    expect(
      korrekturVorStartProblem(
        xml({
          taxes: [
            { rate: 1900, category: "S", base: -2513, tax: -477 },
            { rate: 0, category: "E", base: -1000, tax: 0 },
          ],
          gross: -3990,
        }),
        start,
      ),
    ).toMatch(/Steuerkategorie S, E/);
    // Aus dem Review: Kategorie und Satz gehören zusammen (EN 16931 BR-S-5, BR-Z-5, BR-E-5), die Beträge zur Summe (BR-CO-15)
    expect(korrekturVorStartProblem(xml({ taxes: [{ rate: 1900, category: "E", base: -2513, tax: -477 }] }), start)).toMatch(/Steuerkategorie E mit 19 %/);
    expect(korrekturVorStartProblem(xml({ taxes: [{ rate: 1900, category: "Z", base: -2513, tax: -477 }] }), start)).toMatch(/Steuerkategorie Z mit 19 %/);
    expect(korrekturVorStartProblem(xml({ taxes: [{ rate: 0, category: "E", base: -2990, tax: -100 }], gross: -3090 }), start)).toMatch(
      /Steuerkategorie E mit 0 % und Steuer/,
    );
    expect(korrekturVorStartProblem(xml({ taxes: [{ rate: 0, category: "S", base: -2990, tax: 0 }], gross: -2990 }), start)).toMatch(
      /Steuerkategorie S mit 0 %/,
    );
    expect(korrekturVorStartProblem(xml({ taxes: [{ rate: 1900, category: "S", base: 0, tax: 0 }] }), start)).toMatch(/keine Beträge je Steuersatz/);
    expect(korrekturVorStartProblem(xml({ gross: -3990 }), start)).toMatch(/Summe der Steuersätze \(-29,90\s€\) passt nicht zum Gesamtbetrag \(-39,90\s€/);
    expect(korrekturVorStartProblem(xml(), start, { number: "SHOP-S-1043", issueDate: "2026-01-08" })).toMatch(/Nummer SHOP-S-1042 statt SHOP-S-1043/);
    expect(korrekturVorStartProblem(xml(), start, { number: "SHOP-S-1042", issueDate: "2026-01-09" })).toMatch(/Datum 08\.01\.2026 statt 09\.01\.2026/);
  });
});
