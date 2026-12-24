import { describe, expect, it } from "vitest";
import { suggestMatches, verteileVorschlaege, type MatchTransaction, type OpenItem } from "./matching.ts";
import { skontoZahlfristen } from "./skonto.ts";

/*
 * Gleich hohe offene Posten (#3739): Bei Gleichstand gewinnt der Beleg mit dem näheren Datum, und ein Posten, den ein
 * Umsatz genau trifft, steht bei keinem zweiten Umsatz als Vorschlag. Namen und Beträge erfunden.
 */
const beleg = (id: string, date: string, over: Partial<OpenItem> = {}): OpenItem => ({
  type: "document",
  id,
  number: id,
  date,
  dueDate: null,
  open: -1350,
  partyName: "Flughafenbus Musterstadt GmbH",
  partyIbans: [],
  ...over,
});
const rechnung = (id: string, date: string, over: Partial<OpenItem> = {}): OpenItem => beleg(id, date, { type: "invoice", open: 11_900, ...over });
const umsatz = (id: string, bookingDate: string, over: Partial<MatchTransaction> = {}) => ({
  id,
  bookingDate,
  amount: -1350,
  counterpartyName: "Kartenzahlung Flughafenbus Musterstadt",
  purpose: "Kartenzahlung",
  ...over,
});
const eingang = (id: string, bookingDate: string, purpose = "Danke") => umsatz(id, bookingDate, { amount: 11_900, purpose });

const beste = (bookingDate: string, items: OpenItem[], over: Partial<MatchTransaction> = {}) =>
  suggestMatches(umsatz("u", bookingDate, over), items).map((v) => v.item.id);
const verteile = (umsaetze: ReturnType<typeof umsatz>[], items: OpenItem[]) =>
  verteileVorschlaege(umsaetze.map((tx) => ({ tx, vorschlaege: suggestMatches(tx, items, items.length) })));
const verteilt = (umsaetze: ReturnType<typeof umsatz>[], items: OpenItem[]) =>
  Object.fromEntries([...verteile(umsaetze, items)].map(([id, vorschlaege]) => [id, vorschlaege[0]?.item.id ?? null]));

describe("Gleichstand bei Belegen (#3739)", () => {
  it("der nähere Beleg gewinnt, auch wenn er der jüngere ist", () => {
    expect(beste("2026-12-04", [beleg("F-1001", "2026-12-01"), beleg("F-1002", "2026-12-03")])).toEqual(["F-1002", "F-1001"]);
  });

  it("bei gleichem Abstand gewinnt der Beleg, der nicht nach der Zahlung datiert", () => {
    expect(beste("2026-12-02", [beleg("danach", "2026-12-03"), beleg("davor", "2026-12-01")])).toEqual(["davor", "danach"]);
  });

  it("das Datum macht aus einer Kursdifferenz einen Vorschlag", () => {
    const dollar = beleg("D-1", "2026-12-01", { currency: "USD", open: -1330 });
    expect(beste("2026-12-02", [dollar], { counterpartyName: "Unbekannt" })).toEqual(["D-1"]);
    expect(beste("2026-12-20", [dollar], { counterpartyName: "Unbekannt" })).toEqual([]);
  });

  it("ein Beleg steht vor einer gleich hohen Rechnungskorrektur, auch wenn sie älter ist", () => {
    expect(beste("2026-12-20", [rechnung("K-1", "2026-11-20", { open: -1350 }), beleg("F-1001", "2026-12-01")])).toEqual(["F-1001", "K-1"]);
  });

  it("die Fälligkeit zählt wie das Belegdatum", () => {
    const faellig = beleg("faellig", "2026-11-18", { dueDate: "2026-12-02" });
    expect(beste("2026-12-02", [beleg("frisch", "2026-12-01"), faellig])).toEqual(["faellig", "frisch"]);
  });

  it("danach gewinnt der ältere", () => {
    const [a, b] = [beleg("alt", "2026-11-18", { dueDate: "2026-12-02" }), beleg("neu", "2026-12-02")];
    expect(beste("2026-12-02", [b, a])).toEqual(["alt", "neu"]);
  });

  it("mehr Punkte schlagen das nähere Datum", () => {
    const items = [beleg("fern", "2026-11-30", { number: "FB-77123" }), beleg("nah", "2026-12-02")];
    expect(beste("2026-12-02", items, { purpose: "FB-77123" })).toEqual(["fern", "nah"]);
  });

  it("bei Ausgangsrechnungen gewinnt weiter die ältere", () => {
    expect(suggestMatches(eingang("u", "2026-12-04"), [rechnung("R-2", "2026-12-03"), rechnung("R-1", "2026-11-20")]).map((v) => v.item.id)).toEqual([
      "R-1",
      "R-2",
    ]);
  });
});

describe("jeder Posten nur einmal (#3739)", () => {
  const zwei = [beleg("F-1001", "2026-12-01"), beleg("F-1002", "2026-12-03")];

  it("zwei gleich hohe Umsätze bekommen jeder den Beleg mit dem näheren Datum, in jeder Reihenfolge", () => {
    const [a, b] = [umsatz("a", "2026-12-02"), umsatz("b", "2026-12-04")];
    for (const umsaetze of [
      [a, b],
      [b, a],
    ])
      expect(verteilt(umsaetze, zwei)).toEqual({ a: "F-1001", b: "F-1002" });
  });

  it("gibt es nur einen Beleg, bekommt ihn nur der nähere Umsatz", () => {
    expect(verteilt([umsatz("a", "2026-12-02"), umsatz("b", "2026-12-05")], [zwei[0]!])).toEqual({ a: "F-1001", b: null });
  });

  it("bei gleichem Abstand bekommt ihn der ältere Umsatz", () => {
    const faellig = beleg("F-0990", "2026-11-20", { dueDate: "2026-12-03" });
    expect(verteilt([umsatz("a", "2026-12-04"), umsatz("b", "2026-12-02")], [faellig])).toEqual({ a: null, b: "F-0990" });
  });

  it("eine Zahlung am Tag nach dem Beleg geht vor einer am Tag davor", () => {
    expect(verteilt([umsatz("davor", "2026-11-30"), umsatz("danach", "2026-12-02")], [zwei[0]!])).toEqual({ davor: null, danach: "F-1001" });
  });

  it("der bessere Treffer geht vor dem näheren Datum", () => {
    const fremd = umsatz("fremd", "2026-12-01", { counterpartyName: "Kiosk am Markt" });
    expect(verteilt([fremd, umsatz("b", "2026-12-04")], [zwei[0]!])).toEqual({ fremd: null, b: "F-1001" });
  });

  it("wer die Nummer nennt, behält seinen Vorschlag und geht vor", () => {
    const items = [beleg("F-1001", "2026-12-01", { number: "FB-77123" }), beleg("F-1002", "2026-12-03")];
    const nennt = umsatz("nennt", "2026-12-20", { purpose: "FB-77123", counterpartyName: "Unbekannt" });
    expect(verteilt([umsatz("a", "2026-12-01"), nennt], items)).toEqual({ a: "F-1002", nennt: "F-1001" });
    // Auch vor einem Umsatz mit mehr Punkten: Betrag, IBAN, Name und Datum sagen, wer zahlt, nicht was
    const iban = "DE02100100100006820101";
    const bekannt = umsatz("bekannt", "2026-12-01", { counterpartyIban: iban });
    expect(verteilt([bekannt, nennt], [{ ...items[0]!, partyIbans: [iban] }])).toEqual({ bekannt: null, nennt: "F-1001" });
  });

  it("zwei Umsätze, die dieselbe Nummer nennen, behalten beide ihren Vorschlag und belegen nur diesen", () => {
    const items = [rechnung("R-1", "2026-11-20", { number: "2026-031" })];
    expect(verteilt([eingang("a", "2026-12-01", "RE 2026-031"), eingang("b", "2026-12-02", "RE 2026-031")], items)).toEqual({ a: "R-1", b: "R-1" });
    const [a, b, dritter] = [eingang("a", "2026-12-01", "RE 2026-031"), eingang("b", "2026-12-02", "RE 2026-031"), eingang("dritter", "2026-12-03")];
    expect(verteilt([a, b, dritter], [...items, rechnung("R-2", "2026-11-25")])).toEqual({ a: "R-1", b: "R-1", dritter: "R-2" });
  });

  it("zwei gleich hohe Eingänge bekommen die Rechnungen nach Alter", () => {
    const items = [rechnung("R-2", "2026-12-01"), rechnung("R-1", "2026-11-20")];
    expect(verteilt([eingang("b", "2026-12-04"), eingang("a", "2026-12-02")], items)).toEqual({ a: "R-1", b: "R-2" });
  });

  it("eine Zahlung vor der Rechnung steht hinter einer späteren", () => {
    const items = [rechnung("R-1", "2026-12-01")];
    expect(verteilt([eingang("alt", "2025-03-10"), eingang("neu", "2026-12-10")], items)).toEqual({ alt: null, neu: "R-1" });
    expect(verteilt([eingang("vorkasse", "2026-11-28")], items)).toEqual({ vorkasse: "R-1" });
  });

  it("bucht die Bank immer später, bleiben Belege und Umsätze in ihrer Reihenfolge", () => {
    const tag = (n: number) => `2026-12-0${n}`;
    const belege = [5, 1, 4, 2, 3].map((n) => beleg(`B${n}`, tag(n)));
    const umsaetze = [2, 6, 3, 5, 4].map((n) => umsatz(`U${n}`, tag(n)));
    expect(verteilt(umsaetze, belege)).toEqual({ U2: "B1", U3: "B2", U4: "B3", U5: "B4", U6: "B5" });
  });

  it("eine alte Zahlung ohne eigenen Beleg verschiebt die Belege der neuen nicht", () => {
    const [alt, neu] = [umsatz("alt", "2026-03-10"), umsatz("neu", "2026-12-02")];
    const spaeter = umsatz("spaeter", "2026-12-04");
    expect(verteilt([alt, neu], zwei)).toEqual({ alt: "F-1002", neu: "F-1001" });
    expect(verteilt([alt, neu, spaeter], [...zwei, beleg("F-1003", "2026-12-05")])).toEqual({ alt: "F-1003", neu: "F-1001", spaeter: "F-1002" });
    // Auch wenn die neue ohnehin vor ihrem Beleg bucht
    expect(verteilt([alt, umsatz("neu", "2026-11-30")], zwei)).toEqual({ alt: "F-1002", neu: "F-1001" });
    // Ohne passenden Namen genauso, auch wenn alle Belege vor den neuen Zahlungen datieren
    const fremd = umsatz("fremd", "2026-03-10", { counterpartyName: "Kiosk am Markt" });
    expect(verteilt([fremd, umsatz("b", "2026-12-04"), umsatz("c", "2026-12-05")], [...zwei, beleg("F-0999", "2026-11-30")])).toEqual({
      fremd: "F-0999",
      b: "F-1001",
      c: "F-1002",
    });
  });

  it("die Reihenfolge gibt keiner Zahlung statt eines Belegs vom selben Tag einen, der nach ihr datiert", () => {
    const items = [beleg("A", "2026-12-02"), beleg("B", "2026-12-03")];
    expect(verteilt([umsatz("frueh", "2026-12-01"), umsatz("spaet", "2026-12-02")], items)).toEqual({ frueh: "B", spaet: "A" });
    // Datieren ohnehin beide Belege nach beiden Zahlungen, bleibt es bei der Reihenfolge
    const danach = [beleg("A", "2026-12-04"), beleg("B", "2026-12-05")];
    expect(verteilt([umsatz("frueh", "2026-12-01"), umsatz("spaet", "2026-12-02")], danach)).toEqual({ frueh: "A", spaet: "B" });
  });

  it("bei gleichem Datum entscheidet die Nummer, nicht die Reihenfolge beim Laden", () => {
    const [a, b] = [beleg("F-1", "2026-12-01"), beleg("F-2", "2026-12-01")];
    const umsaetze = [umsatz("a", "2026-12-01"), umsatz("b", "2026-12-02")];
    for (const items of [
      [a, b],
      [b, a],
    ])
      expect(verteilt(umsaetze, items)).toEqual({ a: "F-1", b: "F-2" });
    expect(
      beste("2026-12-02", [
        { ...b, id: "1" },
        { ...a, id: "2" },
      ]),
    ).toEqual(["2", "1"]);
    expect(
      beste("2026-12-02", [
        { ...a, id: "2" },
        { ...a, id: "1" },
      ]),
    ).toEqual(["1", "2"]);
  });

  it("auch bei zwölf Zahlungen, wenn die letzte mehr als fünf Tage nach dem ersten Beleg bucht", () => {
    const tag = (n: number) => `2026-12-${String(n).padStart(2, "0")}`;
    const nummern = [7, 1, 12, 4, 9, 2, 11, 5, 8, 3, 10, 6];
    const belege = nummern.map((n) => beleg(`B${n}`, tag(n)));
    const umsaetze = nummern.map((n) => umsatz(`U${n + 1}`, tag(n + 1)));
    expect(verteilt(umsaetze, belege)).toEqual(Object.fromEntries(nummern.map((n) => [`U${n + 1}`, `B${n}`])));
  });

  it("auch wenn erst ein späterer Tausch den früheren möglich macht", () => {
    const items = [beleg("B-1", "2026-12-01", { dueDate: "2026-12-23" }), beleg("B-2", "2026-12-02"), beleg("B-3", "2026-12-03", { dueDate: "2026-12-20" })];
    const zahlungen = [umsatz("U-1", "2026-12-02"), umsatz("U-2", "2026-12-03"), umsatz("U-3", "2026-12-20")];
    expect(verteilt(zahlungen, items)).toEqual({ "U-1": "B-1", "U-2": "B-2", "U-3": "B-3" });
  });

  it("eine spätere Zahlung an jemand anderen nimmt keiner den näheren Beleg", () => {
    const kiosk = umsatz("kiosk", "2026-12-20", { counterpartyName: "Kiosk am Markt" });
    expect(verteilt([umsatz("bus", "2026-12-04"), kiosk], zwei)).toEqual({ bus: "F-1002", kiosk: "F-1001" });
  });

  it("die Reihenfolge entfernt die Zahlungen zusammen nicht weiter von ihren Belegen", () => {
    const items = [beleg("A", "2026-11-20", { dueDate: "2026-12-04" }), beleg("B", "2026-12-01")];
    expect(verteilt([umsatz("frueh", "2026-12-01"), umsatz("spaet", "2026-12-04")], items)).toEqual({ frueh: "B", spaet: "A" });
  });

  it("die Reihenfolge kostet keinen Umsatz Punkte", () => {
    // U-frueh trifft nur B-spaet mit Datum (± 5 Tage); getauscht verlöre der Vorschlag diesen Grund
    const items = [beleg("B-frueh", "2026-11-20", { dueDate: "2026-12-10" }), beleg("B-spaet", "2026-12-01")];
    expect(verteilt([umsatz("U-frueh", "2026-12-02"), umsatz("U-spaet", "2026-12-10")], items)).toEqual({ "U-frueh": "B-spaet", "U-spaet": "B-frueh" });
    // Trifft U-spaet keinen von beiden mit Datum, verlöre nur U-frueh
    const ohneFrist = [beleg("B-frueh", "2026-11-20"), beleg("B-spaet", "2026-12-01")];
    expect(verteilt([umsatz("U-frueh", "2026-12-02"), umsatz("U-spaet", "2026-12-20")], ohneFrist)).toEqual({
      "U-frueh": "B-spaet",
      "U-spaet": "B-frueh",
    });
    // Umgekehrt gewänne U-frueh, was U-spaet verlöre, auch wenn beide zusammen näher an ihren Belegen lägen
    const danach = [beleg("B-frueh", "2026-12-04"), beleg("B-spaet", "2026-12-11")];
    expect(verteilt([umsatz("U-frueh", "2026-12-01"), umsatz("U-spaet", "2026-12-05")], danach)).toEqual({
      "U-frueh": "B-spaet",
      "U-spaet": "B-frueh",
    });
  });

  it("ein besserer Treffer mit Skonto oder Kursdifferenz behält seinen Vorschlag", () => {
    const iban = "DE02100100100006820101";
    const mitSkonto = rechnung("R-1", "2026-12-01", {
      partyIbans: [iban],
      skonto: skontoZahlfristen([{ days: 10, percent: 200 }], "2026-12-01", 11_900, "BY"),
    });
    const kunde = umsatz("kunde", "2026-12-05", { amount: 11_662, counterpartyIban: iban });
    const fremd = umsatz("fremd", "2026-12-04", { amount: 11_900, counterpartyName: "Unbekannt" });
    expect(verteilt([kunde, fremd], [mitSkonto]).kunde).toBe("R-1");
    const dollar = beleg("D-1", "2026-12-01", { currency: "USD", partyIbans: [iban], open: -10_000 });
    const karte = umsatz("karte", "2026-12-02", { amount: -10_150, counterpartyIban: iban });
    expect(verteilt([karte, umsatz("fremd", "2026-12-20", { amount: -10_000, counterpartyName: "Unbekannt" })], [dollar]).karte).toBe("D-1");
  });

  it("ist der genaue Treffer vergeben, geht ein besserer mit Kursdifferenz vor dem Beleg eines Fremden, und der bleibt frei", () => {
    const iban = "DE02100100100006820101";
    const bus = { partyIbans: [iban] };
    const items = [
      beleg("B-1", "2026-12-01", bus),
      beleg("D-1", "2026-12-01", { ...bus, currency: "USD", open: -1330 }),
      beleg("K-1", "2026-11-20", { partyName: "Kiosk am Markt" }),
    ];
    const zahlungen = [umsatz("spaeter", "2026-12-03", { counterpartyIban: iban }), umsatz("naeher", "2026-12-02", { counterpartyIban: iban })];
    expect(verteilt(zahlungen, items)).toEqual({ spaeter: "D-1", naeher: "B-1" });
    const unbekannt = umsatz("unbekannt", "2026-12-20", { counterpartyName: "Unbekannt" });
    const alle = verteile([...zahlungen, unbekannt], items);
    expect(alle.get("spaeter")!.map((v) => v.item.id)).toEqual(["D-1"]);
    expect(alle.get("unbekannt")!.map((v) => v.item.id)).toEqual(["K-1"]);
  });

  it("eine Zahlung mit Skonto belegt keine zweite Rechnung", () => {
    const iban = "DE02100100100006820101";
    const skonto = skontoZahlfristen([{ days: 10, percent: 200 }], "2026-12-01", 11_900, "BY");
    const items = [rechnung("R-1", "2026-12-01", { partyIbans: [iban], skonto }), rechnung("R-2", "2026-11-30", { open: 11_662 })];
    const mitSkonto = umsatz("skonto", "2026-12-05", { amount: 11_662, counterpartyIban: iban });
    const fremd = umsatz("fremd", "2026-12-06", { amount: 11_662, counterpartyName: "Unbekannt" });
    expect(verteilt([mitSkonto, fremd], items)).toEqual({ skonto: "R-1", fremd: "R-2" });
    // Nennt ein anderer die Rechnung, hilft auch die bekannte IBAN nicht
    const nennt = { ...eingang("nennt", "2026-12-04", "RE 2026-031"), counterpartyName: "Unbekannt" };
    expect(verteilt([mitSkonto, nennt], [{ ...items[0]!, number: "2026-031" }])).toEqual({ skonto: null, nennt: "R-1" });
  });

  it("wer schon einen Posten hat, zeigt den eines anderen auch nicht als zweiten Vorschlag", () => {
    const fremd = umsatz("fremd", "2026-12-04", { counterpartyName: "Kiosk am Markt" });
    const vorschlaege = verteile([umsatz("a", "2026-12-02"), fremd], zwei);
    expect([...vorschlaege].map(([id, liste]) => [id, liste.map((v) => v.item.id)])).toEqual([
      ["a", ["F-1001"]],
      ["fremd", ["F-1002"]],
    ]);
  });

  it("die Reihenfolge nimmt keinem Umsatz den Beleg, den er nennt", () => {
    const iban = "DE02100100100006820101";
    const items = [
      beleg("frueh", "2026-12-01", { number: "FB-77123", partyIbans: [iban] }),
      beleg("spaet", "2026-12-03", { number: "FB-77124", partyIbans: [iban] }),
    ];
    const nennt = umsatz("nennt", "2026-12-03", { purpose: "FB-77123 FB-77124", counterpartyName: "Unbekannt" });
    expect(verteilt([nennt, umsatz("a", "2026-12-08", { counterpartyIban: iban })], items)).toEqual({ nennt: "spaet", a: "frueh" });
  });

  it("ein Teilbetrag belegt den Posten auch dann nicht, wenn der genaue Treffer vergeben ist", () => {
    const iban = "DE02100100100006820101";
    const items = [beleg("klein", "2026-12-01", { number: "FB-77123" }), beleg("gross", "2026-12-01", { open: -5000, partyIbans: [iban] })];
    const nennt = umsatz("nennt", "2026-12-02", { purpose: "FB-77123" });
    const [a, b] = [umsatz("a", "2026-12-02", { counterpartyIban: iban }), umsatz("b", "2026-12-03", { amount: -1400, counterpartyIban: iban })];
    expect(verteilt([nennt, a, b], items)).toEqual({ nennt: "klein", a: "gross", b: "gross" });
  });

  it("Teilzahlungen belegen den Posten nicht und behalten ihn", () => {
    const iban = "DE02100100100006820101";
    const items = [beleg("gross", "2026-12-01", { open: -10_000, partyIbans: [iban] })];
    const teil = (id: string, tag: string) => umsatz(id, tag, { amount: -4000, counterpartyIban: iban });
    expect(verteilt([teil("a", "2026-12-02"), teil("b", "2026-12-03")], items)).toEqual({ a: "gross", b: "gross" });
  });

  it("die übrigen Treffer bleiben, nur vergebene Posten fehlen", () => {
    const drei = [...zwei, beleg("F-1003", "2026-12-20")];
    const vorschlaege = verteile([umsatz("a", "2026-12-02"), umsatz("b", "2026-12-04")], drei);
    expect(vorschlaege.get("a")!.map((v) => v.item.id)).toEqual(["F-1001", "F-1003"]);
  });

  it("Beleg und Rechnung mit derselben Kennung sind zwei Posten", () => {
    const items = [beleg("x", "2026-12-01"), rechnung("x", "2026-12-01", { open: -1350 })];
    const ids = [...verteile([umsatz("a", "2026-12-02"), umsatz("b", "2026-12-04")], items).values()].map((v) => v[0]?.item.type);
    expect(new Set(ids)).toEqual(new Set(["document", "invoice"]));
  });
});
