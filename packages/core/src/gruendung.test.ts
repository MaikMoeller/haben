import { describe, expect, it } from "vitest";
import { ebilanzPosition } from "./ebilanz.ts";
import { bargruendungFehler, bargruendungLines, bargruendungAus, KAPITAL_KONTEN, suggestStammeinlage } from "./gruendung.ts";
import { abschluss } from "./hgb.ts";
import { manualPostingIssues } from "./manual.ts";
import { formatEuro } from "./money.ts";
import { ACCOUNTS } from "./posting.ts";

const VOLL = { stammkapital: 2_500_000, eingefordert: 2_500_000 };
const HALB = { stammkapital: 2_500_000, eingefordert: 1_250_000 };

describe.each([
  ["SKR03", "0730", "0800", "0820"],
  ["SKR04", "3510", "2900", "2910"],
] as const)("Bargründung, %s (#4172)", (kr, gesellschafter, kapital, nichtEingefordert) => {
  it("bucht das Stammkapital gegen das Gesellschafter-Verrechnungskonto", () => {
    const lines = bargruendungLines(kr, VOLL);
    expect(lines).toEqual([
      { account: gesellschafter, debit: 2_500_000, credit: 0 },
      { account: kapital, debit: 0, credit: 2_500_000 },
    ]);
    expect(manualPostingIssues(lines, kr, "gmbh")).toEqual([]);
  });

  it("setzt die nicht eingeforderte Einlage vom gezeichneten Kapital ab (§ 272 Abs. 1 Satz 2 HGB)", () => {
    const lines = bargruendungLines(kr, HALB);
    expect(lines).toEqual([
      { account: gesellschafter, debit: 1_250_000, credit: 0 },
      { account: nichtEingefordert, debit: 1_250_000, credit: 0 },
      { account: kapital, debit: 0, credit: 2_500_000 },
    ]);
    expect(manualPostingIssues(lines, kr, "gmbh")).toEqual([]);
    const bilanz = abschluss(
      kr,
      lines.map((l) => ({ account: l.account, saldo: l.debit - l.credit })),
    );
    expect(bilanz.bilanz).toMatchObject({ "aktiva.B": 1_250_000, "passiva.A": 1_250_000 });
    expect(ebilanzPosition(kr, KAPITAL_KONTEN[kr].nichtEingefordert, 1_250_000)).toBe("bs.eqLiab.equity.subscribed.unpaidCap");
  });

  it("liest Stammkapital und eingeforderten Teil aus der Buchung zurück", () => {
    for (const angaben of [VOLL, HALB]) expect(bargruendungAus(kr, bargruendungLines(kr, angaben))).toEqual(angaben);
  });

  it("erkennt andere Buchungen nicht als Bargründung", () => {
    const fremd = [
      { account: ACCOUNTS[kr].forderungen, debit: 2_500_000, credit: 0 },
      { account: kapital, debit: 0, credit: 2_500_000 },
    ];
    expect(bargruendungAus(kr, fremd)).toBeNull();
    expect(
      bargruendungAus(
        kr,
        [...bargruendungLines(kr, VOLL)].map((l) => ({ ...l, debit: l.credit, credit: l.debit })),
      ),
    ).toBeNull();
    expect(bargruendungAus(kr, [])).toBeNull();
  });
});

describe("Angaben zur Bargründung", () => {
  it.each([
    ["gmbh", 2_500_000, 1_250_000, {}],
    // Ein Viertel von 100.000 € ist mehr als 12.500 €
    ["gmbh", 10_000_000, 2_500_000, {}],
    ["gmbh", 10_000_000, 2_499_999, { eingefordert: expect.stringContaining("25.000,00") }],
    ["gmbh", 2_500_000, 1_249_999, { eingefordert: expect.stringContaining("12.500,00") }],
    ["gmbh", 2_500_000, 2_500_001, { eingefordert: expect.stringContaining("höchstens") }],
    ["gmbh", 2_499_900, 2_499_900, { stammkapital: expect.stringContaining("25.000") }],
    ["gmbh", 2_500_050, 2_500_050, { stammkapital: expect.stringContaining("vollen Euro") }],
    ["ug", 100, 100, {}],
    ["ug", 0, 0, { stammkapital: expect.any(String) }],
    ["ug", 2_500_000, 2_500_000, { stammkapital: expect.stringContaining("GmbH") }],
    ["ug", 100_000, 50_000, { eingefordert: expect.stringContaining("ganz") }],
  ] as const)("%s: Stammkapital %i, eingefordert %i", (rechtsform, stammkapital, eingefordert, fehler) => {
    expect(bargruendungFehler(rechtsform, { stammkapital, eingefordert })).toEqual(fehler);
  });
});

describe("Vorschlag in der Bank", () => {
  const konto = { purpose: "geschaeft", provider: null } as const;
  const einlage = 2_500_000;
  const tx = (amount: number, purpose = "") => ({ amount, purpose });

  it("schlägt den Eingang über die offene Einlage vor, auch ohne Verwendungszweck", () => {
    expect(suggestStammeinlage(tx(2_500_000), einlage, konto)).toEqual({
      kind: "privat",
      stammeinlage: true,
      reasons: [`Einlage auf das Stammkapital, noch ${formatEuro(2_500_000)} offen`],
    });
  });

  it("schlägt einen Teil nur vor, wenn der Verwendungszweck ihn nennt", () => {
    expect(suggestStammeinlage(tx(1_000_000, "Stammeinlage Gesellschafterin A"), einlage, konto)?.kind).toBe("privat");
    expect(suggestStammeinlage(tx(1_000_000, "Rechnung 2026-001"), einlage, konto)).toBeNull();
    expect(suggestStammeinlage(tx(2_600_000, "Stammkapital"), einlage, konto)).toBeNull();
  });

  it("schlägt nichts vor ohne offene Einlage, bei Abgängen, auf dem Privatkonto und beim Zahlungsdienstleister", () => {
    expect(suggestStammeinlage(tx(2_500_000, "Stammkapital"), 0, konto)).toBeNull();
    expect(suggestStammeinlage(tx(-2_500_000, "Stammkapital"), einlage, konto)).toBeNull();
    expect(suggestStammeinlage(tx(2_500_000), einlage, { purpose: "privat", provider: null })).toBeNull();
    expect(suggestStammeinlage(tx(2_500_000), einlage, { purpose: "zahlungsdienstleister", provider: "paypal" })).toBeNull();
  });
});
