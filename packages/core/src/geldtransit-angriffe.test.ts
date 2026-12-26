import { describe, expect, it } from "vitest";
import { istKartenausgleichSeite } from "./geldtransit.ts";
import { type OwnAccount, suggestDirectBooking } from "./matching-direkt.ts";

/* Angriffstests zum Textmuster der Sammelabbuchung (#521): Rechenzeit und fremder Text auf einem Eingang */

describe("Textmuster „Mastercard/Visa Abrechnung“ (#521)", () => {
  it("rechnet auch bei langen, gebauten Texten nur linear", () => {
    const n = 2_000_000;
    const texte = [
      " ".repeat(n),
      `${" ".repeat(n)}mastercard`,
      `mastercard${" ".repeat(n)}x`,
      `mastercard${"-".repeat(n)}abrechnun`,
      `visa${" -".repeat(n / 2)}`,
      "mastercard ".repeat(n / 10),
      `visa abrechnun`.repeat(n / 10),
      `american${" ".repeat(n)}express abrechnun`,
    ];
    for (const text of texte) {
      const start = performance.now();
      istKartenausgleichSeite("geschaeft", -100, { purpose: text, counterpartyName: text });
      const ms = performance.now() - start;
      expect(ms).toBeLessThan(1000);
    }
  });

  it("schlägt für einen Eingang auf dem Bankkonto nichts vor, egal was der Zahler schreibt", () => {
    const konten = [
      { id: "g", name: "Giro", iban: "DE89370400440532013000", purpose: "geschaeft" },
      { id: "k", name: "Karte", iban: null, purpose: "kreditkarte" },
    ] as unknown as OwnAccount[];
    for (const purpose of ["MASTERCARD Abrechnung 12/2026", "VISA-Abrechnung"]) {
      const tx = { amount: 11900, purpose, counterpartyName: "Fremder", counterpartyIban: null, bookingDate: "2026-10-01" };
      expect(istKartenausgleichSeite("geschaeft", tx.amount, tx)).toBe(false);
      expect(suggestDirectBooking(tx as never, konten[0]!, konten)).toBeNull();
    }
  });
});
