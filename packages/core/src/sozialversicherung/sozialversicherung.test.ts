import { describe, expect, it } from "vitest";
import { fehlendeSozialversicherungJahre, SOZIALVERSICHERUNG_JAHRE, type SvEingabe, type SvMinijob, sozialversicherung } from "./index.ts";

/**
 * Erwartungswerte: Wo eine Quelle den Betrag nennt, steht sie am Test. Sonst ist der Wert von Hand aus den Sätzen
 * in `werte.ts` gerechnet (Entgelt × Satz, kaufmännisch auf Cent) und der Rechenweg steht im Kommentar.
 */

const MINIJOB: SvMinijob = {
  personengruppe: "minijob",
  entgelt: 603_00,
  gesetzlichKrankenversichert: true,
  rvBefreit: false,
  pauschsteuer: true,
  u1: true,
};

function rechne(eingabe: SvEingabe, jahr = 2026) {
  const r = sozialversicherung(jahr, eingabe);
  if (!r.ok) throw new Error(r.meldung);
  return r;
}

describe("sozialversicherung, Jahressperre", () => {
  it("rechnet nur Jahre mit hinterlegten Werten, nie mit denen des Vorjahres", () => {
    expect(SOZIALVERSICHERUNG_JAHRE).toEqual([2025, 2026]);
    expect(sozialversicherung(2027, MINIJOB)).toEqual({
      ok: false,
      grund: "nicht-hinterlegt",
      meldung: "Die Sozialversicherungswerte 2027 sind noch nicht hinterlegt.",
    });
    expect(sozialversicherung(2024, MINIJOB)).toMatchObject({ ok: false, grund: "nicht-hinterlegt" });
  });

  it("verlangt die Werte des laufenden Jahres, die des Folgejahres erst ab 1. Januar", () => {
    expect(fehlendeSozialversicherungJahre(new Date("2026-11-30T12:00:00Z"))).toEqual([]);
    expect(fehlendeSozialversicherungJahre(new Date("2026-12-31T12:00:00Z"))).toEqual([]);
    expect(fehlendeSozialversicherungJahre(new Date("2027-01-02T12:00:00Z"))).toEqual([2027]);
  });

  // Liest das echte Datum: Ab 1. Januar schlägt er fehl, bis die Werte des Jahres hinterlegt sind (Skill jahreswerte,
  // „Sozialversicherung“). Ab Dezember meldet der Workflow „Jahreswerte prüfen“ das fehlende Jahr als Issue.
  it("Jahreswechsel (echtes Datum): Werte des laufenden Jahres sind hinterlegt", () => {
    expect(fehlendeSozialversicherungJahre(new Date())).toEqual([]);
  });
});

it("berechnet keine Beiträge für sozialversicherungspflichtig Beschäftigte mehr", () => {
  expect(sozialversicherung(2026, { personengruppe: "beschaeftigt", entgelt: 4000_00 })).toMatchObject({ ok: false, grund: "nicht-unterstuetzt" });
});

describe("Minijob (gewerblich)", () => {
  it("2025: 556 € ergeben 194,99 € im Beitragsnachweis (#3240)", () => {
    // DATEV-Gegenprobe https://github.com/Speicherstadt/haben/issues/3240 und Abgabentabelle der Minijob-Zentrale
    // https://magazin.minijob-zentrale.de/minijob-abgaben-2025/ – 163,85 € AG-Beiträge, 11,12 € Steuer, 20,02 € AN-Rente.
    const r = rechne({ ...MINIJOB, entgelt: 556_00 }, 2025);
    expect(r.kv).toEqual({ an: 0, ag: 72_28 });
    expect(r.rv).toEqual({ an: 20_02, ag: 83_40 });
    expect(r.umlagen).toEqual({ u1: 6_12, u2: 1_22, insolvenzgeld: 83 });
    expect(r.pauschsteuer).toBe(11_12);
    expect(r.arbeitgeber).toBe(174_97);
    expect(r.arbeitgeber + r.arbeitnehmer).toBe(194_99);
  });

  it("556,01 € überschreiten nur die Grenze 2025", () => {
    const e = { ...MINIJOB, entgelt: 556_01 };
    expect(sozialversicherung(2025, e)).toMatchObject({ ok: false, grund: "ungueltig" });
    expect(sozialversicherung(2026, e).ok).toBe(true);
  });

  it("rechnet die Abgaben an der Grenze von 603 €", () => {
    // 603 €: KV 13 % = 78,39 €, RV 15 % = 90,45 €, Pauschsteuer 2 % = 12,06 €, AN 3,6 % = 21,71 €
    // U1 0,8 % = 4,82 €, U2 0,22 % = 1,33 €, Insolvenzgeld 0,15 % = 0,90 €; zusammen 187,95 €. Sätze und Obergrenze
    // 31,17 % aus der Tabelle der Minijob-Zentrale, Abgaben & Steuern für Gewerbetreibende
    // (https://www.minijob-zentrale.de/DE/fuer-gewerbetreibende/abgaben-und-steuern/abgaben-und-steuern_node.html)
    expect(rechne(MINIJOB)).toEqual({
      ok: true,
      personengruppe: "minijob",
      bemessung: { kvPv: 603_00, rvAv: 603_00, arbeitnehmer: null },
      kv: { an: 0, ag: 78_39 },
      kvZusatz: { an: 0, ag: 0 },
      pv: { an: 0, ag: 0 },
      rv: { an: 21_71, ag: 90_45 },
      av: { an: 0, ag: 0 },
      umlagen: { u1: 4_82, u2: 1_33, insolvenzgeld: 90 },
      pauschsteuer: 12_06,
      arbeitnehmer: 21_71,
      arbeitgeber: 187_95,
    });
  });

  it("rundet über 175 € den vollen RV-Beitrag und den Anteil des Beschäftigten, der Arbeitgeber trägt die Differenz", () => {
    // 542,10 € (#1619), Ausdruck des Minijob-Rechners der Minijob-Zentrale: RV 18,6 % = 100,83 € (Beitragsgruppe 0100),
    // Anteil des Beschäftigten 3,6 % = 19,52 €, Arbeitgeber 100,83 € − 19,52 € = 81,31 € (nicht 15 % = 81,32 €);
    // Abgaben an die Minijob-Zentrale zusammen 188,48 €
    // https://www.minijob-zentrale.de/DE/fuer-gewerbetreibende/minijob-rechner
    const r = rechne({ ...MINIJOB, entgelt: 542_10 });
    expect(r.rv).toEqual({ an: 19_52, ag: 81_31 });
    expect(r.rv.an + r.rv.ag).toBe(100_83);
    expect(r.arbeitgeber).toBe(168_96);
    expect(r.arbeitnehmer + r.arbeitgeber).toBe(188_48);
  });

  it.each([2025, 2026])("%i rechnet den RV-Anteil unter 175 € aus der Mindestbemessung", (jahr) => {
    // Mindestbemessung nach § 163 Abs. 8 SGB VI, https://www.gesetze-im-internet.de/sgb_6/__163.html
    // Minijob-Zentrale, FAQ „Kann ich von jedem noch so kleinen Gehalt in die Rentenversicherung einzahlen?“: 150 € →
    // Mindestbeitrag 32,55 €, AG 22,50 €, AN 10,05 € (§ 2 Abs. 1 Satz 5 BVV)
    // https://www.minijob-zentrale.de/DE/meta/faq-bereich/rentenversicherung/54_kann_ich_von_kleinem_gehalt_in_rv_einzahlen/faq_54_kann_ich_von_kleinem_gehalt_in_rv_einzahlen.html
    expect(rechne({ ...MINIJOB, entgelt: 150_00 }, jahr).rv).toEqual({ an: 10_05, ag: 22_50 });
    const r = rechne({ ...MINIJOB, entgelt: 100_00 }, jahr);
    expect(r.rv).toEqual({ an: 17_55, ag: 15_00 }); // 32,55 € − 15,00 €
    expect(r.bemessung.rvAv).toBe(175_00);
    expect(rechne({ ...MINIJOB, entgelt: 175_00 }, jahr).rv).toEqual({ an: 6_30, ag: 26_25 }); // 3,6 % / 15 %
  });

  it("lässt den Anteil des Beschäftigten bei RV-Befreiung weg und ohne gesetzliche KV die Pauschale", () => {
    const r = rechne({ ...MINIJOB, rvBefreit: true, gesetzlichKrankenversichert: false, pauschsteuer: false, u1: false });
    expect(r.rv).toEqual({ an: 0, ag: 90_45 });
    expect(r.kv).toEqual({ an: 0, ag: 0 });
    expect(r.umlagen).toEqual({ u1: 0, u2: 1_33, insolvenzgeld: 90 });
    expect(r.pauschsteuer).toBe(0);
    expect(rechne({ ...MINIJOB, entgelt: 100_00, rvBefreit: true }).rv).toEqual({ an: 0, ag: 15_00 });
  });

  it("lehnt Entgelt über 603 € ab", () => {
    expect(sozialversicherung(2026, { ...MINIJOB, entgelt: 603_01 })).toEqual({
      ok: false,
      grund: "ungueltig",
      meldung: "Ein Minijob endet bei 603,00 € im Monat.",
    });
  });
});

describe("Gesellschafter-Geschäftsführer ohne SV-Pflicht", () => {
  it("zahlt keine Beiträge und keine Umlagen", () => {
    const r = rechne({ personengruppe: "ggf", entgelt: 8000_00 });
    expect([r.kv, r.kvZusatz, r.pv, r.rv, r.av]).toEqual(Array(5).fill({ an: 0, ag: 0 }));
    expect(r.umlagen).toEqual({ u1: 0, u2: 0, insolvenzgeld: 0 });
    expect([r.arbeitnehmer, r.arbeitgeber]).toEqual([0, 0]);
  });
});

describe("nicht unterstützte und ungültige Eingaben", () => {
  it.each([
    ["mehrfachbeschaeftigung", { mehrfachbeschaeftigung: true }, "Mehrfachbeschäftigung"],
    ["kurzfristig", { kurzfristig: true }, "kurzfristige Beschäftigung"],
    ["auszubildend", { auszubildend: true }, "Auszubildende"],
    ["privathaushalt", { privathaushalt: true }, "Minijob im Privathaushalt"],
    ["einmalzahlung", { einmalzahlung: 500_00 }, "Einmalzahlung"],
    ["svTage", { svTage: 15 }, "Teilmonat"],
  ] as const)("lehnt %s ab, statt zu rechnen", (_, zusatz, text) => {
    expect(sozialversicherung(2026, { ...MINIJOB, ...zusatz })).toEqual({
      ok: false,
      grund: "nicht-unterstuetzt",
      meldung: `Sozialversicherung mit ${text} ist nicht unterstützt.`,
    });
  });

  it("rechnet mit neutralen Werten wie ohne sie", () => {
    const neutral = { mehrfachbeschaeftigung: false, kurzfristig: false, auszubildend: false, privathaushalt: false, einmalzahlung: 0, svTage: 30 };
    expect(sozialversicherung(2026, { ...MINIJOB, ...neutral })).toEqual(sozialversicherung(2026, MINIJOB));
    const zwei = sozialversicherung(2026, { ...MINIJOB, mehrfachbeschaeftigung: true, kurzfristig: true });
    expect(zwei.ok === false && zwei.meldung).toBe("Sozialversicherung mit Mehrfachbeschäftigung, kurzfristige Beschäftigung ist nicht unterstützt.");
  });

  it.each([
    ["Cent-Bruchteile", { entgelt: 100.5 }, "Das Entgelt muss ein ganzer, nicht negativer Betrag in Cent sein."],
    ["negatives Entgelt", { entgelt: -1 }, "Das Entgelt muss ein ganzer, nicht negativer Betrag in Cent sein."],
    ["31 SV-Tage", { svTage: 31 }, "Die SV-Tage müssen eine ganze Zahl von 1 bis 30 sein."],
  ])("lehnt %s ab", (_, zusatz, meldung) => {
    expect(sozialversicherung(2026, { ...MINIJOB, ...(zusatz as Partial<SvMinijob>) })).toEqual({ ok: false, grund: "ungueltig", meldung });
  });
});
