import { describe, expect, it } from "vitest";
import {
  abweichendeZeitraeume,
  letztesEinschalten,
  kleinunternehmerAm,
  kleinunternehmerBeiLeistung,
  kleinunternehmerBeimBezug,
  kleinunternehmerNachWechsel,
  kleinunternehmerImMonat,
  kleinunternehmerImZeitraum,
  kleinunternehmerVerlauf,
  type KleinunternehmerStand,
  regelbesteuertVorWechsel,
  regelbesteuerungAbNach,
  wechseltZurRegelbesteuerung,
} from "./kleinunternehmer-stand.ts";

describe("Kleinunternehmer-Stand aus dem Protokoll (#276)", () => {
  const stand = {
    aenderungen: [
      { date: "2026-01-02", value: true },
      { date: "2026-10-15", value: false },
    ],
    aktuell: false,
  };

  it("liest den Stand am Ende eines Tages, vor dem ersten Eintrag den ersten bekannten", () => {
    expect(kleinunternehmerAm(stand, "2025-12-31")).toBe(true);
    expect(kleinunternehmerAm(stand, "2026-10-14")).toBe(true);
    expect(kleinunternehmerAm(stand, "2026-10-15")).toBe(false);
    expect(kleinunternehmerAm({ aenderungen: [], aktuell: true }, "2026-05-01")).toBe(true);
  });

  it.each([
    ["2026-01-01", "2026-10-14", "ganz"],
    ["2026-01-01", "2026-10-15", "teils"],
    ["2026-10-14", "2026-10-14", "ganz"],
    ["2026-10-14", "2026-10-31", "teils"],
    ["2026-10-15", "2026-10-15", "nein"],
    ["2026-11-01", "2026-11-30", "nein"],
  ] as const)("im Zeitraum %s bis %s: %s", (von, bis, erwartet) => {
    expect(kleinunternehmerImZeitraum(stand, { von, bis })).toBe(erwartet);
  });

  it.each([
    ["2025-12-01", "2025-12-31", "nein"],
    ["2026-01-01", "2026-01-31", "ganz"],
    ["2026-01-01", "2026-12-31", "ganz"],
    ["2025-12-01", "2026-01-31", "teils"],
    ["2025-12-01", "2026-01-04", "teils"],
  ] as const)("am 05.01. eingeschaltet gilt § 19 ab dem 1. Januar: %s bis %s: %s", (von, bis, erwartet) => {
    const eingeschaltet = {
      aenderungen: [
        { date: "2025-03-01", value: false },
        { date: "2026-01-05", value: true },
      ],
      aktuell: true,
    };
    expect(kleinunternehmerImZeitraum(eingeschaltet, { von, bis })).toBe(erwartet);
  });

  it.each([
    ["2026-01-01", "2026-01-04", "ganz"],
    ["2026-01-01", "2026-09-30", "ganz"],
    ["2026-01-01", "2026-12-31", "teils"],
    ["2026-10-15", "2026-12-31", "nein"],
  ] as const)("im selben Jahr ein- und ausgeschaltet: %s bis %s: %s", (von, bis, erwartet) => {
    const gewechselt = {
      aenderungen: [
        { date: "2025-03-01", value: false },
        { date: "2026-01-05", value: true },
        { date: "2026-10-15", value: false, ab: true },
      ],
      aktuell: false,
    };
    expect(kleinunternehmerImZeitraum(gewechselt, { von, bis })).toBe(erwartet);
  });

  it.each([
    ["2025-12-01", "2025-12-31"],
    ["2025-12-01", "2026-01-31"],
    ["2026-01-01", "2026-01-31"],
  ])("am 03.01. ausgeschaltet, am 10.01. wieder eingeschaltet: %s bis %s gilt er ganz", (von, bis) => {
    const zurueckgenommen: KleinunternehmerStand = {
      aenderungen: [
        { date: "2025-03-01", value: true },
        { date: "2026-01-03", value: false },
        { date: "2026-01-10", value: true },
      ],
      aktuell: true,
    };
    expect(kleinunternehmerImZeitraum(zurueckgenommen, { von, bis })).toBe("ganz");
  });

  it("liest den Stand am Ende des Monats", () => {
    expect(kleinunternehmerImMonat(stand, "2026-09-03")).toBe(true);
    expect(kleinunternehmerImMonat(stand, "2026-10-01")).toBe(false);
    expect(kleinunternehmerImMonat(stand, "2026-02-10")).toBe(true);
  });
});

describe("Regelbesteuerung ab einem angegebenen Tag (#2772)", () => {
  const alle = (s: KleinunternehmerStand, tage: string[]) => tage.map((tag) => kleinunternehmerAm(s, tag));

  it("spät umgestellt: der Tag aus „Regelbesteuerung ab“ zählt, nicht der Zeitpunkt der Umstellung", () => {
    const s: KleinunternehmerStand = {
      aenderungen: [
        { date: "2025-03-01", value: true },
        { date: "2026-01-01", value: false, ab: true },
      ],
      aktuell: false,
    };
    expect(alle(s, ["2025-12-31", "2026-01-01", "2026-02-02"])).toEqual([true, false, false]);
    expect(kleinunternehmerImMonat(s, "2026-01-10")).toBe(false);
  });

  it("erst nach dem Wechsel eingerichtet: Trägt der erste Eintrag einen Tag, gilt davor der umgekehrte Stand", () => {
    const s: KleinunternehmerStand = { aenderungen: [{ date: "2026-01-01", value: false, ab: true }], aktuell: false };
    expect(alle(s, ["2025-12-31", "2026-01-01"])).toEqual([true, false]);
    expect(kleinunternehmerImMonat(s, "2025-12-01")).toBe(true);
    expect(kleinunternehmerImMonat(s, "2026-01-01")).toBe(false);
  });

  it("ohne Tag bleibt alles wie bisher, auch nach einem früheren Eintrag mit Tag", () => {
    const ohne: KleinunternehmerStand = {
      aenderungen: [
        { date: "2025-03-01", value: true },
        { date: "2026-02-03", value: false },
        { date: "2026-02-20", value: false },
      ],
      aktuell: false,
    };
    expect(alle(ohne, ["2025-01-01", "2026-02-02", "2026-02-03"])).toEqual([true, true, false]);
  });

  it("ein späterer Eintrag mit Tag berichtigt den Wechsel nach vorn und nach hinten", () => {
    const spaet = { date: "2025-03-01", value: true };
    const frueher: KleinunternehmerStand = {
      aenderungen: [spaet, { date: "2026-02-03", value: false }, { date: "2026-01-01", value: false, ab: true }],
      aktuell: false,
    };
    expect(alle(frueher, ["2025-12-31", "2026-01-01", "2026-02-02"])).toEqual([true, false, false]);
    const spaeter: KleinunternehmerStand = {
      aenderungen: [spaet, { date: "2026-01-01", value: false, ab: true }, { date: "2026-02-01", value: false, ab: true }],
      aktuell: false,
    };
    expect(alle(spaeter, ["2026-01-15", "2026-02-01"])).toEqual([true, false]);
  });

  it("ein wiederholter Eintrag mit demselben Tag ändert nichts, ein neuer Wechsel danach gilt weiter", () => {
    const s: KleinunternehmerStand = {
      aenderungen: [
        { date: "2025-03-01", value: true },
        { date: "2026-01-01", value: false, ab: true },
        { date: "2026-01-01", value: false, ab: true },
        { date: "2028-01-05", value: true },
      ],
      aktuell: true,
    };
    expect(alle(s, ["2025-12-31", "2026-06-01", "2028-01-04", "2028-01-05"])).toEqual([true, false, false, true]);
  });

  it("Verlauf als Abschnitte, der erste ohne Anfang", () => {
    const s: KleinunternehmerStand = {
      aenderungen: [
        { date: "2025-03-01", value: true },
        { date: "2026-01-01", value: false, ab: true },
      ],
      aktuell: false,
    };
    expect(kleinunternehmerVerlauf(s)).toEqual([
      { von: null, value: true },
      { von: "2026-01-01", value: false },
    ]);
    expect(kleinunternehmerVerlauf({ aenderungen: [], aktuell: false })).toEqual([{ von: null, value: false }]);
  });
});

describe("Zeiträume, deren Stand sich ändert (#2772)", () => {
  const bisher: KleinunternehmerStand = { aenderungen: [{ date: "2025-03-01", value: true }], aktuell: true };

  it("Umstellung mit einem früheren Tag: ab diesem Tag", () => {
    const neu = { ...bisher, aenderungen: [...bisher.aenderungen, { date: "2026-01-01", value: false, ab: true }] };
    expect(abweichendeZeitraeume(bisher, neu)).toEqual([{ von: "2026-01-01", bis: null }]);
  });

  it("Berichtigung nach hinten: nur die Tage zwischen altem und neuem Tag", () => {
    const alt: KleinunternehmerStand = { aenderungen: [...bisher.aenderungen, { date: "2026-01-01", value: false, ab: true }], aktuell: false };
    const neu = { ...alt, aenderungen: [...alt.aenderungen, { date: "2026-02-01", value: false, ab: true }] };
    expect(abweichendeZeitraeume(alt, neu)).toEqual([{ von: "2026-01-01", bis: "2026-01-31" }]);
  });

  it("vorher Kleinunternehmer bei bisher immer Regelbesteuerung: alles vor dem Tag", () => {
    const alt: KleinunternehmerStand = { aenderungen: [{ date: "2024-05-01", value: false }], aktuell: false };
    const neu = { ...alt, aenderungen: [...alt.aenderungen, { date: "2026-01-01", value: false, ab: true }] };
    expect(abweichendeZeitraeume(alt, neu)).toEqual([{ von: null, bis: "2025-12-31" }]);
  });

  it("nichts geändert: keine Zeiträume", () => {
    expect(abweichendeZeitraeume(bisher, bisher)).toEqual([]);
  });
});

describe("Beginn des letzten Kleinunternehmer-Abschnitts (#2772)", () => {
  it("nach einer gespeicherten Regelbesteuerung der Tag des Einschaltens, sonst keiner", () => {
    const regelDavor: KleinunternehmerStand = {
      aenderungen: [
        { date: "2024-05-01", value: false },
        { date: "2025-03-01", value: true },
        { date: "2026-01-01", value: false, ab: true },
      ],
      aktuell: false,
    };
    expect(letztesEinschalten(regelDavor)).toBe("2025-03-01");
    expect(letztesEinschalten({ aenderungen: [{ date: "2025-03-01", value: true }], aktuell: true })).toBeNull();
    expect(letztesEinschalten({ aenderungen: [{ date: "2024-05-01", value: false }], aktuell: false })).toBeNull();
  });
});

describe("Regelbesteuerung ab nach dem Speichern (#2772)", () => {
  it("als Kleinunternehmer keiner, beim Ausschalten der angegebene oder keiner, sonst bleibt er", () => {
    const ku = { kleinunternehmer: true, regelbesteuerungAb: null };
    const regel = { kleinunternehmer: false, regelbesteuerungAb: "2026-01-01" };
    expect(regelbesteuerungAbNach(regel, { kleinunternehmer: true, regelbesteuerungAb: "2026-02-01" })).toBeNull();
    expect(regelbesteuerungAbNach(ku, { kleinunternehmer: false, regelbesteuerungAb: "2026-01-01" })).toBe("2026-01-01");
    expect(regelbesteuerungAbNach(ku, { kleinunternehmer: false })).toBeNull();
    expect(regelbesteuerungAbNach(regel, { kleinunternehmer: false })).toBe("2026-01-01");
    expect(regelbesteuerungAbNach(regel, { kleinunternehmer: false, regelbesteuerungAb: null })).toBe("2026-01-01");
    expect(regelbesteuerungAbNach(regel, { kleinunternehmer: false, regelbesteuerungAb: "2025-12-01" })).toBe("2025-12-01");
  });
});

// #2014: maßgeblich ist der Tag, an dem die Leistung ausgeführt wurde (Abschn. 19.7 Abs. 1 Satz 1 UStAE)
describe("Kleinunternehmer am Leistungstag einer Rechnung (#2014)", () => {
  // Bis 31.12.2026 Kleinunternehmer, am 05.01.2027 umgestellt mit „Regelbesteuerung ab 01.01.2027“
  const stand: KleinunternehmerStand = {
    aenderungen: [
      { date: "2026-03-01", value: true },
      { date: "2027-01-01", value: false, ab: true },
    ],
    aktuell: false,
  };

  it("nimmt das Ende des Leistungszeitraums, sonst den Anfang, sonst das Rechnungsdatum", () => {
    expect(kleinunternehmerBeiLeistung(stand, { belegdatum: "2027-01-08", leistungVon: "2026-12-01", leistungBis: "2026-12-31" })).toBe(true);
    expect(kleinunternehmerBeiLeistung(stand, { belegdatum: "2027-01-08", leistungVon: "2026-12-15", leistungBis: null })).toBe(true);
    expect(kleinunternehmerBeiLeistung(stand, { belegdatum: "2027-01-08" })).toBe(false);
  });

  it("ein Zeitraum über den Wechsel hinweg zählt nach seinem Ende", () => {
    expect(kleinunternehmerBeiLeistung(stand, { belegdatum: "2027-01-20", leistungVon: "2026-12-15", leistungBis: "2027-01-15" })).toBe(false);
  });

  it("fragt in den Formularen, sobald ein Datum feststeht", () => {
    expect(kleinunternehmerNachWechsel(stand, { belegdatum: "2027-01-08", leistungVon: "2026-12-15" })).toBe(true);
    expect(kleinunternehmerNachWechsel(stand, { belegdatum: "2027-01-08" })).toBe(false);
    expect(kleinunternehmerNachWechsel(stand, { belegdatum: "" })).toBeUndefined();
  });
});

// #2938: Umsätze vor dem Übergang zu § 19 unterliegen der Regelbesteuerung, auch wenn die Rechnung danach kommt
// (Abschn. 19.7 Abs. 5 Satz 1 UStAE). Der Übergang gilt ab dem 1. Januar: § 19 Abs. 1 Satz 1 UStG fragt nach dem Umsatz
// je Kalenderjahr, und Haben lässt das Einschalten nur zu, solange im Jahr nichts gebucht ist.
describe("Leistung vor dem Wechsel zum Kleinunternehmer (#2938)", () => {
  // Regelbesteuert, am 05.01.2027 auf Kleinunternehmer umgestellt
  const zurueck: KleinunternehmerStand = {
    aenderungen: [
      { date: "2025-01-10", value: false },
      { date: "2027-01-05", value: true },
    ],
    aktuell: true,
  };

  it("eine Leistung aus dem Jahr davor bleibt regelbesteuert, auch mit Rechnung nach dem Wechsel", () => {
    expect(kleinunternehmerBeiLeistung(zurueck, { belegdatum: "2027-01-10", leistungVon: "2026-12-15" })).toBe(false);
    expect(kleinunternehmerNachWechsel(zurueck, { belegdatum: "2027-01-10", leistungVon: "2026-12-15" })).toBe(false);
  });

  it("eine Leistung im Jahr des Wechsels fällt unter § 19, auch vor dem Tag der Umstellung", () => {
    expect(kleinunternehmerBeiLeistung(zurueck, { belegdatum: "2027-01-10", leistungBis: "2027-01-03" })).toBe(true);
    expect(kleinunternehmerNachWechsel(zurueck, { belegdatum: "2027-01-10" })).toBe(true);
  });

  it("ein Zeitraum über den Jahreswechsel zählt nach seinem Ende", () => {
    expect(kleinunternehmerBeiLeistung(zurueck, { belegdatum: "2027-01-20", leistungVon: "2026-12-15", leistungBis: "2027-01-15" })).toBe(true);
    expect(kleinunternehmerBeiLeistung(zurueck, { belegdatum: "2027-01-20", leistungVon: "2026-12-01", leistungBis: "2026-12-31" })).toBe(false);
  });

  // Für die EÜR (Anleitung zur Anlage EÜR 2026, Zeile 12): Zahlung als Kleinunternehmer auf eine solche Leistung
  it("eine Zahlung im Jahr als Kleinunternehmer auf eine Leistung aus dem Jahr davor zählt wie bei Regelbesteuerung", () => {
    expect(regelbesteuertVorWechsel(zurueck, { belegdatum: "2027-01-10", leistungBis: "2026-12-15" }, 2027)).toBe(true);
    expect(regelbesteuertVorWechsel(zurueck, { belegdatum: "2027-01-10", leistungBis: "2027-01-03" }, 2027)).toBe(false);
  });
});

// Maintainer-Entscheidung zu #2851: Mitten im Jahr unterliegt auch ein vorher ausgeführter, danach vereinnahmter Umsatz der
// Regelbesteuerung (Abschn. 19.7 Abs. 1 Satz 2 und 3 UStAE); § 19 nach dem Wechsel nur für Leistungen aus einem früheren Kalenderjahr
describe("Wechsel mitten im Jahr (#2014)", () => {
  // Kleinunternehmer, am 10.06.2026 umgestellt mit „Regelbesteuerung ab 01.06.2026“
  const mitten: KleinunternehmerStand = {
    aenderungen: [
      { date: "2025-03-01", value: true },
      { date: "2026-06-01", value: false, ab: true },
    ],
    aktuell: false,
  };

  it("eine Leistung im Jahr des Wechsels fällt nicht mehr unter § 19, auch vor dem Wechseltag", () => {
    expect(kleinunternehmerBeiLeistung(mitten, { belegdatum: "2026-06-20", leistungVon: null, leistungBis: "2026-05-20" })).toBe(false);
    expect(kleinunternehmerNachWechsel(mitten, { belegdatum: "2026-06-20", leistungBis: "2026-05-20" })).toBe(false);
  });

  it("eine Leistung aus dem Vorjahr schon", () => {
    expect(kleinunternehmerBeiLeistung(mitten, { belegdatum: "2026-06-20", leistungBis: "2025-12-15" })).toBe(true);
  });

  // Anleitung zur Anlage EÜR 2026, Zeile 12: Was bis zur Überschreitung der Grenze vereinnahmt wird, ist steuerfrei
  it("eine Zahlung vor dem Wechseltag auf eine Leistung im selben Jahr zählt in der EÜR weiter als Kleinunternehmer", () => {
    expect(regelbesteuertVorWechsel(mitten, { belegdatum: "2026-03-10", leistungBis: "2026-03-10" }, 2026)).toBe(false);
  });

  it("Wechsel zum 1. Januar: die Leistung vom 15.12. des Vorjahres bleibt nach § 19", () => {
    const januar: KleinunternehmerStand = { ...mitten, aenderungen: [mitten.aenderungen[0]!, { date: "2026-01-01", value: false, ab: true }] };
    expect(kleinunternehmerBeiLeistung(januar, { belegdatum: "2026-01-08", leistungBis: "2025-12-15" })).toBe(true);
  });
});

// #3124: Den Vorsteuerabzug entscheidet der Stand an dem Tag, an dem die Eingangsleistung ausgeführt wurde, nicht der Eingang
// der Rechnung (UStAE 15.1 Abs. 5 Satz 2 und 6, Abs. 6 Satz 1)
describe("Kleinunternehmer beim Bezug einer Eingangsleistung (#3124)", () => {
  // Bis 31.12.2026 Kleinunternehmer, am 05.01.2027 umgestellt mit „Regelbesteuerung ab 01.01.2027“
  const wechsel: KleinunternehmerStand = {
    aenderungen: [
      { date: "2026-03-01", value: true },
      { date: "2027-01-01", value: false, ab: true },
    ],
    aktuell: false,
  };

  it("nimmt den Tag der Leistung: das Ende des Zeitraums, sonst den Anfang", () => {
    expect(kleinunternehmerBeimBezug(wechsel, { belegdatum: "2027-01-08", leistungVon: "2026-12-01", leistungBis: "2026-12-10" })).toBe(true);
    expect(kleinunternehmerBeimBezug(wechsel, { belegdatum: "2027-01-08", leistungVon: "2026-12-15", leistungBis: null })).toBe(true);
    // Rechnung vor dem Wechsel, Leistung danach: abziehbar (UStAE 15.1 Abs. 5 Satz 1 Nr. 1)
    expect(kleinunternehmerBeimBezug(wechsel, { belegdatum: "2026-12-20", leistungBis: "2027-01-05" })).toBe(false);
  });

  it("ohne Leistungsdatum das Belegdatum", () => {
    expect(kleinunternehmerBeimBezug(wechsel, { belegdatum: "2026-12-10" })).toBe(true);
    expect(kleinunternehmerBeimBezug(wechsel, { belegdatum: "2027-01-02" })).toBe(false);
  });

  it("Wechsel zum Kleinunternehmer: eine Leistung aus der Zeit davor zählt nach der Regelbesteuerung", () => {
    const zurueck: KleinunternehmerStand = {
      aenderungen: [
        { date: "2025-01-10", value: false },
        { date: "2026-12-14", value: true },
      ],
      aktuell: true,
    };
    expect(kleinunternehmerBeimBezug(zurueck, { belegdatum: "2026-12-20", leistungBis: "2026-12-01" })).toBe(false);
    expect(kleinunternehmerBeimBezug(zurueck, { belegdatum: "2026-12-01" })).toBe(false);
    expect(kleinunternehmerBeimBezug(zurueck, { belegdatum: "2026-12-20" })).toBe(true);
  });

  // Eine sonstige Leistung über einen Zeitraum ist mit seinem Ende ausgeführt (UStAE 13.1 Abs. 3 Satz 2), wie bei Rechnungen (#2014)
  it("ein Zeitraum über den Wechsel zählt nach seinem Ende, nicht nach dem Belegdatum", () => {
    expect(kleinunternehmerBeimBezug(wechsel, { belegdatum: "2026-12-01", leistungVon: "2026-12-01", leistungBis: "2027-01-31" })).toBe(false);
    expect(kleinunternehmerBeimBezug(wechsel, { belegdatum: "2027-02-01", leistungVon: "2026-12-01", leistungBis: "2027-01-31" })).toBe(false);
    // Endet er am Tag des Wechsels, zählt schon der neue Stand; am Vortag noch der alte
    expect(kleinunternehmerBeimBezug(wechsel, { belegdatum: "2026-12-01", leistungVon: "2026-12-01", leistungBis: "2027-01-01" })).toBe(false);
    expect(kleinunternehmerBeimBezug(wechsel, { belegdatum: "2027-01-15", leistungVon: "2026-12-01", leistungBis: "2026-12-31" })).toBe(true);
  });

  it("Wechsel zum Kleinunternehmer: ein Zeitraum, der danach endet, zählt als Kleinunternehmer", () => {
    const zurueck: KleinunternehmerStand = {
      aenderungen: [
        { date: "2025-01-10", value: false },
        { date: "2026-12-14", value: true },
      ],
      aktuell: true,
    };
    expect(kleinunternehmerBeimBezug(zurueck, { belegdatum: "2026-12-01", leistungVon: "2026-12-01", leistungBis: "2026-12-31" })).toBe(true);
    expect(kleinunternehmerBeimBezug(zurueck, { belegdatum: "2026-12-01", leistungVon: "2026-12-01", leistungBis: "2026-12-13" })).toBe(false);
  });

  // Für den Vorsteuerabzug zählt der Tag, nicht das Jahr wie bei den eigenen Umsätzen (kleinunternehmerBeiLeistung, UStAE 19.7 Abs. 1)
  it("Wechsel zur Regelbesteuerung mitten im Jahr: eine Leistung davor zählt als Kleinunternehmer", () => {
    const mitten: KleinunternehmerStand = {
      aenderungen: [
        { date: "2025-03-01", value: true },
        { date: "2026-06-01", value: false, ab: true },
      ],
      aktuell: false,
    };
    expect(kleinunternehmerBeimBezug(mitten, { belegdatum: "2026-06-20", leistungBis: "2026-05-20" })).toBe(true);
    expect(kleinunternehmerBeimBezug(mitten, { belegdatum: "2026-05-25", leistungVon: "2026-05-01", leistungBis: "2026-06-01" })).toBe(false);
  });

  it("ohne Verlauf der heutige Stand", () => {
    expect(kleinunternehmerBeimBezug({ aenderungen: [], aktuell: true }, { belegdatum: "2026-05-01", leistungBis: "2026-04-30" })).toBe(true);
    expect(kleinunternehmerBeimBezug({ aenderungen: [], aktuell: false }, { belegdatum: "2026-05-01" })).toBe(false);
  });
});

describe("wechseltZurRegelbesteuerung (#4093)", () => {
  const jahre = (aenderungen: KleinunternehmerStand["aenderungen"], aktuell = false) =>
    [2025, 2026, 2027, 2028].filter((year) => wechseltZurRegelbesteuerung({ aenderungen, aktuell }, year));
  it.each([
    [
      "zum 1. Januar",
      [
        { date: "2024-03-01", value: true },
        { date: "2026-01-01", value: false, ab: true },
      ],
      [2026],
    ],
    [
      "am 31. Dezember",
      [
        { date: "2024-03-01", value: true },
        { date: "2026-12-31", value: false },
      ],
      [2026],
    ],
    ["vor Haben Kleinunternehmer, Tag nachgetragen", [{ date: "2027-01-01", value: false, ab: true }], [2027]],
    [
      "im selben Jahr erst Kleinunternehmer, dann regelbesteuert",
      [
        { date: "2024-03-01", value: false },
        { date: "2026-01-02", value: true },
        { date: "2026-07-15", value: false, ab: true },
      ],
      [2026],
    ],
    [
      "Tag später berichtigt: Das Jahr wandert mit",
      [
        { date: "2024-03-01", value: true },
        { date: "2027-02-10", value: false },
        { date: "2026-12-01", value: false, ab: true },
      ],
      [2026],
    ],
    ["nie Kleinunternehmer", [{ date: "2026-03-01", value: false }], []],
    ["weiter Kleinunternehmer", [{ date: "2026-01-02", value: true }], []],
    [
      "erst regelbesteuert, dann Kleinunternehmer",
      [
        { date: "2024-03-01", value: false },
        { date: "2026-01-02", value: true },
      ],
      [],
    ],
  ])("%s", (_fall, aenderungen, erwartet) => {
    expect(jahre(aenderungen)).toEqual(erwartet);
  });
  it("ohne gespeicherten Wechsel: kein Jahr", () => {
    expect(jahre([], true)).toEqual([]);
    expect(jahre([])).toEqual([]);
  });
});
