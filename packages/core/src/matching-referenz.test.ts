import { describe, expect, it } from "vitest";
import { bankKennungen, gegenbuchungUeberReferenz, gemeinsameReferenz, mitReferenzabgleich, type ReferenzSeite } from "./matching-referenz.ts";

/*
 * Abgleich über die Referenz (#1949): Bankzeile und Umsatz im Konto des Zahlungsdienstleisters nennen dieselbe Kennung.
 * Alle Kennungen, Namen und Beträge sind erfunden.
 */

const LASTSCHRIFT = "1234567890123";
const AUSZAHLUNG = "12345678901234567";
const zweck = (kennung: string) =>
  `${kennung}/PP.1234.PP/. Beispiel GmbH, Ihr Einkauf bei Beispiel GmbH EREF: ${kennung} MREF: ABCD1234 CRED: LU00ZZZ0000000000000000000`;

type Umsatz = ReferenzSeite & { id: string };
const bank = (over: Partial<Umsatz> = {}): Umsatz => ({
  id: "bank",
  provider: null,
  amount: -699,
  open: -699,
  currency: "EUR",
  purpose: zweck(LASTSCHRIFT),
  ...over,
});
const paypal = (over: Partial<Umsatz> = {}): Umsatz => ({
  id: "paypal",
  provider: "paypal",
  amount: 699,
  open: 699,
  currency: "EUR",
  purpose: "Bank Deposit to PP Account · 3CC00000CC0000003",
  bankReference: "3CC00000CC0000003",
  endToEndId: LASTSCHRIFT,
  ...over,
});

describe("Kennung der Bankzeile", () => {
  const lesen = (over: Partial<Umsatz>) => bankKennungen("paypal", bank({ purpose: "", ...over }));

  it("liest die EndToEndId, die Referenz der Bank (DKB: Kundenreferenz) und „EREF“ im Verwendungszweck", () => {
    expect(lesen({ endToEndId: LASTSCHRIFT })).toEqual([LASTSCHRIFT]);
    expect(lesen({ bankReference: LASTSCHRIFT })).toEqual([LASTSCHRIFT]);
    expect(lesen({ purpose: zweck(LASTSCHRIFT) })).toEqual([LASTSCHRIFT]);
    expect(lesen({ purpose: `INSTANT TRANSFER EREF: ${AUSZAHLUNG}` })).toEqual([AUSZAHLUNG]);
    expect(lesen({ purpose: `EREF+${LASTSCHRIFT} MREF+ABCD1234` })).toEqual([LASTSCHRIFT]);
    expect(lesen({ purpose: `EREF:${LASTSCHRIFT}` })).toEqual([LASTSCHRIFT]);
    // Dieselbe Kennung an zwei Stellen zählt einmal
    expect(lesen({ endToEndId: LASTSCHRIFT, purpose: zweck(LASTSCHRIFT) })).toEqual([LASTSCHRIFT]);
  });

  it.each([
    ["ohne EREF", `${LASTSCHRIFT}/PP.1234.PP/. Beispiel GmbH`],
    ["leerer Auftraggeber", "EREF: NOTPROVIDED MREF: ABCD1234"],
    ["Buchstaben in der Kennung", "EREF: 1AB23456CD7890123"],
    ["zu kurz", "EREF: 123456789"],
    ["länger als eine EndToEndId", `EREF: ${"1".repeat(36)}`],
    ["ohne Abstand weitergeschrieben", `EREF: ${LASTSCHRIFT}MREF: ABCD1234`],
    ["durch ein Leerzeichen zerteilt", "EREF: 1234567 890123"],
    ["EREF als Teil eines Wortes", `XEREF: ${LASTSCHRIFT}`],
    ["Transaktionscode von PayPal", "TXID 1AB23456CD7890123"],
  ])("nennt keine Kennung: %s", (_, purpose) => {
    expect(lesen({ purpose })).toEqual([]);
  });

  it("bleibt bei überlangen Verwendungszwecken schnell", () => {
    const start = performance.now();
    for (const purpose of ["EREF: ".repeat(200_000), `EREF: ${"1".repeat(1_000_000)}`, " ".repeat(1_000_000), `EREF:${" ".repeat(1_000_000)}1`])
      expect(lesen({ purpose })).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it("nimmt 10 bis 35 Ziffern und vergleicht führende Nullen mit", () => {
    expect(lesen({ purpose: "EREF: 1234567890" })).toEqual(["1234567890"]);
    expect(lesen({ purpose: `EREF: ${"1".repeat(35)}` })).toEqual(["1".repeat(35)]);
    expect(lesen({ purpose: `EREF: 000${LASTSCHRIFT}` })).toEqual([`000${LASTSCHRIFT}`]);
  });

  it("gibt es nur für Anbieter mit bekanntem Muster", () => {
    expect(mitReferenzabgleich("paypal")).toBe(true);
    for (const provider of ["stripe", "ebay", "sonstige", null] as const) {
      expect(mitReferenzabgleich(provider)).toBe(false);
      expect(bankKennungen(provider, bank())).toEqual([]);
    }
  });
});

describe("Gegenbuchung über die Referenz", () => {
  const finde = (umsatz: Umsatz, kandidaten: Umsatz[]) => gegenbuchungUeberReferenz(umsatz, kandidaten);

  it("findet zur Lastschrift die Bankgutschrift und zur Auszahlung den Eingang, von beiden Seiten aus", () => {
    expect(finde(bank(), [paypal()])).toEqual({ gegenbuchung: paypal(), referenz: LASTSCHRIFT });
    expect(finde(paypal(), [bank()])).toEqual({ gegenbuchung: bank(), referenz: LASTSCHRIFT });
    const eingang = bank({ amount: 5_000, open: 5_000, purpose: `INSTANT TRANSFER EREF: ${AUSZAHLUNG}` });
    const abbuchung = paypal({ amount: -5_000, open: -5_000, endToEndId: AUSZAHLUNG });
    expect(finde(eingang, [abbuchung])?.gegenbuchung.id).toBe("paypal");
    expect(finde(abbuchung, [eingang])?.gegenbuchung.id).toBe("bank");
  });

  it("gibt jeder von vielen gleich hohen Zahlungen ihr eigenes Gegenstück", () => {
    const kennung = (i: number) => String(1_234_567_890_000 + i);
    const gutschriften = Array.from({ length: 50 }, (_, i) => paypal({ id: `p${i}`, endToEndId: kennung(i) }));
    const treffer = Array.from({ length: 50 }, (_, i) => finde(bank({ purpose: zweck(kennung(i)) }), gutschriften.toReversed())?.gegenbuchung.id);
    expect(treffer).toEqual(gutschriften.map((g) => g.id));
  });

  it.each([
    ["gleicher Betrag, andere Kennung", {}, { endToEndId: "9999999999999" }],
    ["Kennung nur als Teil einer längeren", {}, { endToEndId: `${LASTSCHRIFT}4` }],
    ["Kennung beim Dienstleister fehlt", {}, { endToEndId: null }],
    ["gleiches Vorzeichen", {}, { amount: -699, open: -699 }],
    ["anderer Betrag", {}, { amount: 700, open: 700 }],
    ["andere Währung", {}, { currency: "USD" }],
    ["Gegenstück schon zugeordnet", {}, { open: 0 }],
    ["Gegenstück teilweise zugeordnet", {}, { open: 300 }],
    ["Bankzeile teilweise zugeordnet", { open: -300 }, {}],
    ["Betrag null", { amount: 0, open: 0 }, { amount: 0, open: 0 }],
    ["Dienstleister ohne bekanntes Muster", {}, { provider: "stripe" }],
    ["zwei Bankkonten", {}, { provider: null, purpose: zweck(LASTSCHRIFT) }],
    ["zwei Dienstleister", { provider: "paypal", endToEndId: LASTSCHRIFT }, {}],
  ] as const)("findet nichts: %s", (_, links, rechts) => {
    expect(finde(bank(links), [paypal(rechts)])).toBeNull();
    expect(gemeinsameReferenz(bank(links), paypal(rechts))).toBeNull();
    expect(gemeinsameReferenz(paypal(rechts), bank(links))).toBeNull();
  });

  it("wählt nicht unter mehreren Umsätzen mit derselben Kennung", () => {
    expect(finde(bank(), [paypal(), paypal({ id: "zweiter" })])).toBeNull();
  });
});
