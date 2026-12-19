import { describe, expect, it } from "vitest";
import { kontenAnteilig, type EuerJournalZeile } from "./journal-euer-zahlung.ts";
import { euerAusZeilen, leereEuerAusJournal } from "./journal-euer.ts";
import { ACCOUNTS } from "./posting.ts";

describe("Kostenstellen in der bestehenden EÜR-Wirkung (#2521)", () => {
  const a = { kost1: "A", kost2: null, betrag: 60 };
  const b = { kost1: "B", kost2: "NORD", betrag: 40 };
  const zeile = { account: "4530", debit: 100, credit: 0, taxCode: null, kostenanteile: [a, b] };

  it("zerlegt die ermittelte Kontowirkung, ohne die amtliche EÜR-Zeile zu verändern", () => {
    const mit = euerAusZeilen("SKR03", [zeile], "sonst", leereEuerAusJournal(true));
    const ohne = euerAusZeilen("SKR03", [zeile], "sonst");
    expect(mit.zeilen).toEqual(ohne.zeilen);
    expect(mit.konten).toMatchObject([{ betrag: 100, kostenanteile: [a, b] }]);
  });

  it("verteilt die bereits gerundete Belegteilzahlung centgenau", () => {
    const zeilen: EuerJournalZeile[] = [zeile];
    expect(kontenAnteilig("SKR03", zeilen, "sonst", { "ausgabe:kfzBetrieb": 51 })).toMatchObject([
      {
        betrag: 51,
        kostenanteile: [
          { ...a, betrag: 31 },
          { ...b, betrag: 20 },
        ],
      },
    ]);
  });

  it("behält gegenläufige Kostenstellen bei einem wirksamen saldierten Journalposten", () => {
    const ausgleich = { ...zeile, debit: 60, credit: 60, kostenanteile: [a, { ...b, betrag: -60 }] };
    const mit = euerAusZeilen("SKR03", [ausgleich], "sonst", leereEuerAusJournal(true), false, false, true);
    const ohne = euerAusZeilen("SKR03", [ausgleich], "sonst", leereEuerAusJournal(true));
    expect(mit.zeilen).toEqual(ohne.zeilen);
    expect(ohne.konten).toEqual([]);
    expect(mit.konten).toMatchObject([{ betrag: 0, kostenanteile: [a, { ...b, betrag: -60 }] }]);
  });

  it.each([
    ["SKR03", "1767"],
    ["SKR04", "3817"],
  ] as const)("%s: behält bei EU-Importzahlungen den Steuerhinweis und die Kostenstelle", (kr, ust) => {
    const erloes = ACCOUNTS[kr].erloeseSonder.eu_sonstige;
    const mit = euerAusZeilen(
      kr,
      [
        { account: erloes, debit: 0, credit: 5_000, taxCode: null, kostenanteile: [{ ...a, betrag: -5_000 }] },
        { account: ust, debit: 0, credit: 1_000, taxCode: null },
      ],
      "importZahlung",
      leereEuerAusJournal(true),
      true,
      false,
      true,
    );
    expect(mit.zeilen).toEqual({ einnahmenKleinunternehmer: 6_000 });
    expect(mit).toMatchObject({ importEuUst: 1_000, importKuAbzuege: 6_000 });
    expect([...(mit.importHinweise?.keys() ?? [])]).toContainEqual(expect.stringContaining(ust));
    expect(mit.konten).toContainEqual(expect.objectContaining({ konto: erloes, betrag: 5_000, kostenanteile: [{ ...a, betrag: 5_000 }] }));
  });
});
