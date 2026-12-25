import { describe, expect, it } from "vitest";
import {
  findUnambiguousDirectDebitReturn,
  isDirectDebitCredit,
  findDirectDebitBatch,
  findDirectDebitReturn,
  returnReason,
  type CollectedDirectDebit,
} from "./lastschrift-abgleich.ts";

const item = (overrides: Partial<CollectedDirectDebit> = {}): CollectedDirectDebit => ({
  id: "i1",
  invoiceId: "r1",
  invoiceNumber: "2026-041",
  paymentInfoId: "HABEN-AAAA-1",
  endToEndId: "HABEN-AAAA000011112222",
  mandateReference: "KD-1042-01",
  collectionDate: "2026-11-16",
  amount: 29_750,
  debtorIban: "DE02120300000000202051",
  state: "eingereicht",
  ...overrides,
});

const tx = (overrides: Record<string, unknown> = {}) => ({
  amount: 41_650,
  bookingDate: "2026-11-16",
  purpose: "SEPA-Lastschrift Sammler HABEN-AAAA-1",
  bankReference: null,
  endToEndId: null,
  counterpartyIban: null,
  ...overrides,
});

describe("Sammelgutschrift", () => {
  const items = [item(), item({ id: "i2", invoiceId: "r2", invoiceNumber: "2026-042", endToEndId: "HABEN-BBBB", amount: 11_900 })];

  it("findet den Sammler, dessen offene Lastschriften zusammen den Betrag ergeben", () => {
    expect(findDirectDebitBatch(tx(), items)?.map((i) => i.id)).toEqual(["i1", "i2"]);
  });

  it("nicht bei anderem Betrag, vor dem Einzugstag oder bei schon zugeordneten Lastschriften", () => {
    expect(findDirectDebitBatch(tx({ amount: 41_649 }), items)).toBeNull();
    expect(findDirectDebitBatch(tx({ bookingDate: "2026-11-12" }), items)).toBeNull();
    expect(findDirectDebitBatch(tx({ amount: 11_900 }), [items[0]!, { ...items[1]!, state: "gutgeschrieben" }])).toBeNull();
  });

  it("eine einzelne Lastschrift ist kein Sammler (die findet der normale Vorschlag)", () => {
    expect(findDirectDebitBatch(tx({ amount: 29_750 }), [item()])).toBeNull();
  });

  describe("zwei Sammler mit gleicher Summe (#2636)", () => {
    const erste = [item({ paymentInfoId: "HABEN-AAAA-1" }), item({ id: "i2", paymentInfoId: "HABEN-AAAA-1", endToEndId: "HABEN-B", amount: 11_900 })];
    const zweite = erste.map((i) => ({ ...i, id: `${i.id}z`, paymentInfoId: "HABEN-CCCC-1", endToEndId: `${i.endToEndId}Z` }));
    const beide = [...erste, ...zweite];
    const summe = erste[0]!.amount + erste[1]!.amount;
    const treffer = (felder: Record<string, unknown>, items = beide) => findDirectDebitBatch(tx({ amount: summe, ...felder }), items)?.map((i) => i.id);

    it.each([
      [{ purpose: "SAMMLER HABEN-CCCC-1" }],
      [{ purpose: "SAMMLER HABEN-CCCC-1 500 POSTEN" }],
      [{ purpose: "HABEN-CCCC-1 16.11.2026" }],
      [{ purpose: "2 LASTSCHRIFTEN", bankReference: "HABEN-CCCC-1" }],
      [{ purpose: "SAMMLER HABEN-CC CC-1" }],
    ])("nimmt den Sammler, dessen PmtInfId der Umsatz nennt: %o", (felder) => {
      expect(treffer(felder)).toEqual(["i1z", "i2z"]);
    });

    it("nimmt keinen anderen, wenn der genannte Sammler nicht mehr passt", () => {
      const bezahlt = [{ ...erste[0]!, state: "gutgeschrieben" as const }, erste[1]!, ...zweite];
      expect(treffer({ purpose: "SAMMLER HABEN-AAAA-1" }, bezahlt)).toBeUndefined();
    });

    it("„…-10“ nennt nicht den Sammler „…-1“, auch nicht mit Abstand darin", () => {
      expect(treffer({ purpose: "SAMMLER HABEN-CCCC-10" })).toEqual(["i1", "i2"]);
      const zehnter = zweite.map((i) => ({ ...i, id: `${i.id}0`, paymentInfoId: "HABEN-CCCC-10" }));
      expect(treffer({ purpose: "SAMMLER HABEN-CCCC-1 0" }, [...zweite, ...zehnter])).toEqual(["i1z0", "i2z0"]);
    });

    it("nimmt den kürzer gelesenen Sammler, wenn zum längeren der Betrag nicht passt", () => {
      const zwoelfter = zweite.map((i) => ({ ...i, id: `${i.id}12`, paymentInfoId: "HABEN-CCCC-12", amount: 1 }));
      expect(treffer({ purpose: "HABEN-CCCC-1 2 LASTSCHRIFTEN" }, [...beide, ...zwoelfter])).toEqual(["i1z", "i2z"]);
    });

    it("ist die Gutschrift nur des genannten Sammlers", () => {
      const gutschrift = tx({ amount: summe, purpose: "SAMMLER HABEN-CCCC-1" });
      expect(isDirectDebitCredit(gutschrift, zweite[0]!, beide)).toBe(true);
      expect(isDirectDebitCredit(gutschrift, erste[0]!, beide)).toBe(false);
    });
  });

  it("Sammler mit gleichem Einzugstag aus einer Datei, die die Bank zusammen gutschreibt", () => {
    const frst = item({ paymentInfoId: "HABEN-AAAA-1" });
    const rcur = item({ id: "i2", invoiceId: "r2", paymentInfoId: "HABEN-AAAA-2", endToEndId: "HABEN-BBBB", amount: 11_900 });
    const andererTag = item({
      id: "i3",
      invoiceId: "r3",
      paymentInfoId: "HABEN-AAAA-3",
      endToEndId: "HABEN-CCCC",
      amount: 5_000,
      collectionDate: "2026-11-20",
    });
    expect(findDirectDebitBatch(tx(), [frst, rcur, andererTag])?.map((i) => i.id)).toEqual(["i1", "i2"]);
  });
});

describe("Rücklastschrift", () => {
  const items = [item({ state: "gutgeschrieben" })];

  it("erkennt die Rückgabe an der EndToEndId, mit Gebühr", () => {
    expect(findDirectDebitReturn(tx({ amount: -30_050, endToEndId: "HABEN-AAAA000011112222", purpose: "RETURN AM04" }), items)).toEqual({
      item: items[0],
      fee: 300,
      reason: { code: "AM04", text: "Rückgabe mangels Deckung" },
    });
  });

  it("erkennt sie am Text mit Mandatsreferenz oder Rechnungsnummer", () => {
    const result = findDirectDebitReturn(tx({ amount: -29_750, purpose: "RUECKLASTSCHRIFT MD01 KD-1042-01 Rechnung 2026-041" }), items);
    expect(result).toMatchObject({ fee: 0, reason: { code: "MD01", text: "Kein gültiges Mandat" } });
    expect(findDirectDebitReturn(tx({ amount: -29_750, purpose: "Rücklastschrift Rechnung 2026-041" }), items)?.item.id).toBe("i1");
  });

  it("nicht ohne Bezug, nicht bei kleinerem Betrag, nicht bei Eingängen und nicht vor der Gutschrift", () => {
    expect(findDirectDebitReturn(tx({ amount: -29_750, purpose: "Rücklastschrift" }), items)).toBeNull();
    expect(findDirectDebitReturn(tx({ amount: -20_000, endToEndId: "HABEN-AAAA000011112222" }), items)).toBeNull();
    expect(findDirectDebitReturn(tx({ amount: 29_750, endToEndId: "HABEN-AAAA000011112222" }), items)).toBeNull();
    expect(findDirectDebitReturn(tx({ amount: -29_750, endToEndId: "HABEN-AAAA000011112222" }), [item()])).toBeNull();
  });

  it("Gründe nach EPC173-14 und Anlage 3 der DK, unbekannte nur mit Code", () => {
    expect(returnReason("RETURN MS02 Widerspruch")).toEqual({ code: "MS02", text: "Rückgabe durch den Zahler" });
    expect(returnReason("REJECT AC04 Konto aufgeloest")).toEqual({ code: "AC04", text: "Konto aufgelöst" });
    expect(returnReason("RUECKLASTSCHRIFT MD06")).toEqual({ code: "MD06", text: "Erstattung auf Verlangen des Zahlers" });
    expect(returnReason("RETURN BE05")).toEqual({ code: "BE05", text: null });
    expect(returnReason("Rücklastschrift")).toBeNull();
    // Der Anfang einer IBAN ist kein Grund
    expect(returnReason("Rücklastschrift DE02 1203 0000 0000 2020 51")).toBeNull();
  });
});

describe("Review #481", () => {
  it("ordnet eine Rücklastschrift nur mit Mandatsreferenz nicht der ersten Lastschrift desselben Mandats zu", () => {
    // Zwei Monatsrechnungen auf dasselbe Mandat; zurück kommt die zweite (297,50 € + 3,00 € Entgelt), im Text nur die
    // Mandatsreferenz. Die erste (119,00 €) passt auch dem Betrag nach (Rest wäre ein „Entgelt“ von 181,50 €).
    const items = [
      item({ id: "i1", invoiceId: "r1", invoiceNumber: "2026-041", endToEndId: "HABEN-AAAA", amount: 11_900, state: "gutgeschrieben" }),
      item({ id: "i2", invoiceId: "r2", invoiceNumber: "2026-042", endToEndId: "HABEN-BBBB", amount: 29_750, state: "gutgeschrieben" }),
    ];
    const found = findDirectDebitReturn(tx({ amount: -30_050, purpose: "RUECKLASTSCHRIFT MREF KD-1042-01" }), items);
    expect(found?.item.id).not.toBe("i1");
  });

  it("erkennt die Rückgabegründe für SDD aus EPC173-14 (AC13, CNOR, DNOR, ED05)", () => {
    for (const code of ["AC13", "CNOR", "DNOR", "ED05"]) expect(returnReason(`RETURN ${code}`)?.code).toBe(code);
  });
});

describe("Rücklastschrift ohne Klick (#3603)", () => {
  const eingezogen = item({ state: "gutgeschrieben" });

  it("bucht, was die Lastschrift mit ihrer EndToEndId oder ganzen Rechnungsnummer nennt, mit dem Entgelt", () => {
    expect(
      findUnambiguousDirectDebitReturn(tx({ amount: -30_050, endToEndId: eingezogen.endToEndId, type: "Lastschriftrückgabe" }), [eingezogen]),
    ).toMatchObject({
      item: eingezogen,
      fee: 300,
    });
    // Im Verwendungszweck, von der Bank umbrochen und ohne Abstand zum nächsten Feld
    expect(findUnambiguousDirectDebitReturn(tx({ amount: -29_750, purpose: "RETURN EREF+HABEN-AAAA0000 11112222MREF+KD" }), [eingezogen])).toMatchObject({
      fee: 0,
    });
    expect(
      findUnambiguousDirectDebitReturn(tx({ amount: -30_050, purpose: "RUECKLASTSCHRIFT AM04 KD-1042-01 Rechnung 2026-041" }), [eingezogen]),
    ).toMatchObject({
      fee: 300,
    });
  });

  it("nicht nur mit der Mandatsreferenz: Sie sagt, wer zurückgibt, nicht welche Lastschrift", () => {
    const zweck = tx({ amount: -30_050, purpose: "RUECKLASTSCHRIFT MREF KD-1042-01" });
    expect(findDirectDebitReturn(zweck, [eingezogen])).not.toBeNull();
    expect(findUnambiguousDirectDebitReturn(zweck, [eingezogen])).toBeNull();
  });

  it("nicht, wenn die genannte Nummer nur mit der einer anderen Rechnung beginnt", () => {
    const zweck = tx({ amount: -30_050, purpose: "Rücklastschrift AM04 Rechnung 2026-0412" });
    expect(findDirectDebitReturn(zweck, [eingezogen])).not.toBeNull();
    expect(findUnambiguousDirectDebitReturn(zweck, [eingezogen])).toBeNull();
  });

  it("nicht, wenn die genannte Nummer mit einem Trennzeichen weitergeht", () => {
    expect(findUnambiguousDirectDebitReturn(tx({ amount: -30_050, purpose: "Rücklastschrift AM04 Rechnung 2026-041-2" }), [eingezogen])).toBeNull();
  });

  it("nicht, wenn der Umsatz noch eine zweite Lastschrift nennt, auch eine noch nicht gutgeschriebene", () => {
    const zweite = item({ id: "i2", invoiceId: "r2", invoiceNumber: "2026-042", endToEndId: "HABEN-BBBB", amount: 11_900 });
    const zweck = tx({ amount: -30_050, purpose: "RETURN AM04 Rechnung 2026-041, Rechnung 2026-042" });
    expect(findDirectDebitReturn(zweck, [eingezogen, zweite])).not.toBeNull();
    expect(findUnambiguousDirectDebitReturn(zweck, [eingezogen, zweite])).toBeNull();
    // Widersprechen sich Referenz und Nummer, entscheidet eine Person
    expect(
      findUnambiguousDirectDebitReturn(tx({ amount: -30_050, endToEndId: "HABEN-BBBB", purpose: "RETURN AM04 Rechnung 2026-041" }), [eingezogen, zweite]),
    ).toBeNull();
  });

  it("eine frühere, schon zurückgegebene Lastschrift derselben Rechnung stört nicht", () => {
    const frueher = item({ id: "i0", endToEndId: "HABEN-CCCC", state: "zurueck" });
    expect(findUnambiguousDirectDebitReturn(tx({ amount: -29_750, purpose: "Rücklastschrift AM04 Rechnung 2026-041" }), [frueher, eingezogen])?.item.id).toBe(
      "i1",
    );
  });

  it("nicht, wenn über die Lastschrift hinaus mehr abgeht als ein Bankentgelt", () => {
    const mit = (entgelt: number) =>
      findUnambiguousDirectDebitReturn(tx({ amount: -29_750 - entgelt, endToEndId: eingezogen.endToEndId, purpose: "RETURN" }), [eingezogen]);
    expect(mit(2_000)).toMatchObject({ fee: 2_000 });
    expect(mit(2_001)).toBeNull();
  });

  it("nicht bei einer eigenen Erstattung: „Refund“ und „Rückgabe“ schreibt auch, wer selbst überweist", () => {
    for (const wort of ["Refund", "Rückgabe"]) {
      expect(findUnambiguousDirectDebitReturn(tx({ amount: -29_750, purpose: `${wort} Rechnung 2026-041` }), [eingezogen])).toBeNull();
      expect(findUnambiguousDirectDebitReturn(tx({ amount: -29_750, purpose: `${wort} MD06 Rechnung 2026-041` }), [eingezogen])).not.toBeNull();
    }
  });

  it("nicht nur mit der Referenz: Ohne Rückgabetext der Bank kann es auch ein fremder Einzug sein, der sie nennt", () => {
    expect(findUnambiguousDirectDebitReturn(tx({ amount: -30_050, purpose: `Beitrag November ${eingezogen.endToEndId}` }), [eingezogen])).toBeNull();
  });

  it("nicht, wenn eine fremde IBAN abbucht; die des Kunden, eine eigene oder keine ist in Ordnung", () => {
    const eigene = "DE89370400440532013000";
    const von = (counterpartyIban: string | null) =>
      findUnambiguousDirectDebitReturn(tx({ amount: -30_050, purpose: "RUECKLASTSCHRIFT AM04 Rechnung 2026-041", counterpartyIban }), [eingezogen], [eigene]);
    expect(von("DE02100100100006820101")).toBeNull();
    for (const iban of [eingezogen.debtorIban, "DE89 3704 0044 0532 0130 00", "", null]) expect(von(iban)).not.toBeNull();
  });

  it("„Tech“ und andere Wörter sind kein Rückgabegrund der Bank, ein Kunde kann so heißen", () => {
    for (const name of ["Nova Tech GmbH", "TECH AG", "am04"]) {
      expect(findUnambiguousDirectDebitReturn(tx({ amount: -29_750, purpose: `Refund Rechnung 2026-041 ${name}` }), [eingezogen])).toBeNull();
    }
  });

  it("nicht bei einer eigenen Überweisung, auch wenn ihr Zweck nach Rückgabe klingt", () => {
    const abgang = (type: string | null) => tx({ amount: -29_750, purpose: "Erstattung nach Rücklastschrift, Rechnung 2026-041", type });
    expect(findUnambiguousDirectDebitReturn(abgang("SEPA-Überweisung"), [eingezogen])).toBeNull();
    expect(findUnambiguousDirectDebitReturn(abgang("UEBERWEISUNG"), [eingezogen])).toBeNull();
  });

  it("im Verwendungszweck reicht ein Rückgabewort nicht allein: Ohne Grund oder Referenz kann es eine eigene Erstattung sein", () => {
    const mit = (purpose: string, type: string | null = "Ausgang") => findUnambiguousDirectDebitReturn(tx({ amount: -29_750, purpose, type }), [eingezogen]);
    expect(mit("Return Rechnung 2026-041")).toBeNull();
    expect(mit("Erstattung nach Rücklastschrift, Rechnung 2026-041")).toBeNull();
    expect(mit("Rücklastschrift AM04, Rechnung 2026-041")).not.toBeNull();
    expect(mit(`Return ${eingezogen.endToEndId}`)).not.toBeNull();
    // Der Buchungstext kommt von der Bank und reicht
    expect(mit("Rückgabe Rechnung 2026-041", "Lastschriftrückgabe")).not.toBeNull();
  });

  it("nicht, wenn der Abgang vor dem Einzug gebucht ist: Er gibt einen früheren Einzug zurück, etwa aus einem anderen Programm", () => {
    const am = (bookingDate: string) =>
      findUnambiguousDirectDebitReturn(tx({ amount: -29_750, bookingDate, purpose: "RUECKLASTSCHRIFT AM04 Rechnung 2026-041" }), [
        { ...eingezogen, collectionDate: "2026-11-16" },
      ]);
    expect(am("2026-11-14")).toBeNull();
    expect(am("2026-11-15")).not.toBeNull();
  });

  it("nicht, wenn der Umsatz die Referenz einer anderen Lastschrift trägt, auch einer zurückgegebenen oder fremden", () => {
    const erster = item({ id: "i0", endToEndId: "HABEN-CCCC", state: "zurueck" });
    const zweck = "RUECKLASTSCHRIFT AM04 Rechnung 2026-041";
    const mit = (o: { endToEndId?: string; purpose?: string }) =>
      findUnambiguousDirectDebitReturn(tx({ amount: -29_750, purpose: zweck, ...o }), [erster, eingezogen]);
    expect(mit({ endToEndId: "HABEN-CCCC" })).toBeNull();
    expect(mit({ endToEndId: "LEXWARE-4711" })).toBeNull();
    expect(mit({ purpose: `EREF+LEXWARE-4711 ${zweck}` })).toBeNull();
    expect(mit({ endToEndId: "NOTPROVIDED" })).not.toBeNull();
    expect(mit({ purpose: `EREF+NOTPROVIDEDMREF+KD-1042-01SVWZ+${zweck}` })).not.toBeNull();
    expect(mit({ endToEndId: eingezogen.endToEndId })).not.toBeNull();
  });
});

describe("Gutschrift des Einzugs (#3603)", () => {
  const a = item({ collectionDate: "2026-11-16" });
  const b = item({ id: "i2", invoiceId: "r2", invoiceNumber: "2026-042", endToEndId: "HABEN-BBBB", amount: 11_900, collectionDate: "2026-11-16" });
  const gutschrift = (o: Partial<Parameters<typeof isDirectDebitCredit>[0]> = {}) =>
    tx({ amount: 41_650, bookingDate: "2026-11-16", purpose: "Sammler", ...o });

  it("die Summe des Sammlers am Einzugstag, auch wenn ein Teil davon schon zurück ist", () => {
    expect(isDirectDebitCredit(gutschrift(), a, [a, { ...b, state: "zurueck" }])).toBe(true);
  });

  it("die Referenz der Lastschrift, bei einer einzelnen Gutschrift", () => {
    expect(isDirectDebitCredit(gutschrift({ amount: 29_750, endToEndId: a.endToEndId }), a, [a, b])).toBe(true);
  });

  it("nicht bei anderer Summe, außerhalb der Tage nach dem Einzug oder für eine andere Datei", () => {
    expect(isDirectDebitCredit(gutschrift({ amount: 41_651 }), a, [a, b])).toBe(false);
    expect(isDirectDebitCredit(gutschrift({ bookingDate: "2026-11-14" }), a, [a, b])).toBe(false);
    expect(isDirectDebitCredit(gutschrift({ bookingDate: "2026-12-17" }), a, [a, b])).toBe(false);
    expect(isDirectDebitCredit(gutschrift(), a, [a, { ...b, paymentInfoId: "HABEN-ANDERE-1" }])).toBe(false);
  });
});
