import { describe, expect, it } from "vitest";
import {
  BWA_AFA_ANTEILIG,
  bwaExportZeilen,
  bwaHinweise,
  bwaKopf,
  bwaPlanHerkunft,
  bwaSpalten,
  bwaToCsv,
  type BwaExport,
  type BwaExportZeile,
  zeitraumImDateinamen,
} from "./bwa-export.ts";
import { planMonate } from "./bwa-plan.ts";
import { planHerkunft as herkunftAusPlan, type PlanVergleichsbasis } from "./bwa-plan-vergleich.ts";
import { planWerte, type PlanZeile } from "./bwa-plan-zeilen.ts";
import { bwaKumuliertText, bwaZeitraumText } from "./bwa-zeitraum.ts";

/* Export der BWA (#1635): Zeitraum im Dateinamen, Kopf, CSV. Alle Daten sind erfunden. */

const zeile = (key: string, label: string, art: BwaExportZeile["art"], betrag: number, vergleich: number | null, extra: Partial<BwaExportZeile> = {}) => ({
  key,
  label,
  art,
  betrag,
  kumuliert: betrag * 3,
  vergleich,
  vergleichKumuliert: vergleich === null ? null : vergleich * 2,
  abweichung:
    vergleich === null ? null : { betrag: betrag - vergleich, prozent: vergleich === 0 ? null : Math.round(((betrag - vergleich) * 10_000) / vergleich) },
  anteil: null,
  ...extra,
});

const beispiel: BwaExport = {
  form: "form43",
  firma: "Muster; Design",
  kontenrahmen: "SKR03",
  versteuerung: "ist",
  kleinunternehmer: "nein",
  zeitraum: { von: "2026-03-01", bis: "2026-03-31" },
  kumuliert: { von: "2026-01-01", bis: "2026-03-31" },
  vergleichArt: "vorjahr",
  vergleich: { von: "2025-03-01", bis: "2025-03-31" },
  vergleichKumuliert: { von: "2025-01-01", bis: "2025-03-31" },
  stand: "2026-04-03",
  zeilen: [
    zeile("erloese", "Erlöse aus betrieblicher Tätigkeit", "zeile", 1_234_56, 1_000_00, { anteil: 10_000 }),
    zeile("material", "Material- und Wareneinkauf", "zeile", 0, 0),
    zeile("raum", "Raumkosten", "zeile", 40_000, 50_000, { anteil: 8_125 }),
    zeile("summeKosten", "Summe der Kosten", "summe", 49_230, 50_000, { anteil: 10_000 }),
    zeile("ergebnis", "Vorläufiges betriebswirtschaftliches Ergebnis", "ergebnis", -5, 0),
  ],
  leer: false,
  kennzahlen: {
    zeitraum: [{ key: "kostenquote", label: "Kostenquote", erklaerung: "Summe der Kosten in % der Erlöse", wert: 3_988 }],
    vergleich: [{ key: "kostenquote", label: "Kostenquote", erklaerung: "Summe der Kosten in % der Erlöse", wert: null }],
  },
  vergleichHinweise: [],
  unvollstaendig: ["1 Beleg im Zeitraum oder ohne Datum noch nicht gebucht; fehlt in den Kosten."],
  afaAnteilig: true,
  nachweis: [
    {
      key: "raum",
      label: "Raumkosten",
      posten: [{ konto: "4210", bezeichnung: "Miete", betrag: 40_000 }],
      davon: [],
    },
    {
      key: "abschreibungen",
      label: "Abschreibungen",
      posten: [{ konto: "4830", bezeichnung: "Abschreibungen auf Sachanlagen", betrag: 9_230 }],
      davon: [{ konto: null, bezeichnung: "Kamera", betrag: 5_000, vermerk: "anteilig" }],
    },
  ],
};

describe("Zeitraum im Dateinamen (#2535)", () => {
  it.each([
    [{ von: "2026-03-01", bis: "2026-03-31" }, "2026-03"],
    [{ von: "2026-01-01", bis: "2026-03-31" }, "2026-Q1"],
    [{ von: "2026-04-01", bis: "2026-06-30" }, "2026-Q2"],
    [{ von: "2026-10-01", bis: "2026-12-31" }, "2026-Q4"],
    [{ von: "2026-01-01", bis: "2026-12-31" }, "2026"],
    [{ von: "2026-01-15", bis: "2026-02-10" }, "2026-01-15-bis-2026-02-10"],
    // Ganze Monate, aber weder Monat, Quartal noch Jahr; ein Quartal über den Jahreswechsel gibt es nicht
    [{ von: "2026-02-01", bis: "2026-04-30" }, "2026-02-01-bis-2026-04-30"],
    [{ von: "2025-11-01", bis: "2026-01-31" }, "2025-11-01-bis-2026-01-31"],
    // Über mehr als ein Jahr ist weder Jahr noch Monat
    [{ von: "2025-01-01", bis: "2026-12-31" }, "2025-01-01-bis-2026-12-31"],
    [{ von: "2025-03-01", bis: "2026-03-31" }, "2025-03-01-bis-2026-03-31"],
    [{ von: "2024-02-01", bis: "2024-02-29" }, "2024-02"],
    [{ von: "2026-02-01", bis: "2026-02-27" }, "2026-02-01-bis-2026-02-27"],
    // Nur das Ende fällt auf den Monats-, Quartals- oder Jahresschluss
    [{ von: "2026-03-15", bis: "2026-03-31" }, "2026-03-15-bis-2026-03-31"],
    [{ von: "2026-01-02", bis: "2026-03-31" }, "2026-01-02-bis-2026-03-31"],
    [{ von: "2026-01-02", bis: "2026-12-31" }, "2026-01-02-bis-2026-12-31"],
  ])("%o → %s", (zeitraum, name) => {
    expect(zeitraumImDateinamen(zeitraum)).toBe(name);
  });
});

describe("Kopf und Spalten", () => {
  it("Firma, Gewinnermittlung, Kontenrahmen, Versteuerung, Zeitraum, Vergleich und Stand, vorläufig", () => {
    expect(bwaKopf(beispiel)).toEqual([
      { label: "Firma", wert: "Muster; Design" },
      { label: "Gewinnermittlung", wert: "Einnahmen-Überschuss-Rechnung (§ 4 Abs. 3 EStG)" },
      { label: "Kontenrahmen", wert: "SKR03" },
      { label: "Versteuerung", wert: "Ist (vereinnahmte Entgelte)" },
      { label: "Zeitraum", wert: "März 2026 (01.03.2026–31.03.2026)" },
      { label: "Kumuliert", wert: "1. Quartal 2026 (01.01.2026–31.03.2026)" },
      { label: "Vergleich", wert: "Vorjahreszeitraum: März 2025 (01.03.2025–31.03.2025)" },
      { label: "Stand", wert: "03.04.2026, vorläufig: spätere Buchungen ändern die Zahlen" },
    ]);
  });

  it("GmbH, Soll, ohne Vergleich, ohne Firmennamen, freier Zeitraum nur mit seinen Tagen", () => {
    const kopf = bwaKopf({
      ...beispiel,
      form: "form01",
      firma: "",
      versteuerung: "soll",
      vergleichArt: "keiner",
      vergleich: null,
      zeitraum: { von: "2026-01-15", bis: "2026-02-10" },
    });
    expect(Object.fromEntries(kopf.map((k) => [k.label, k.wert]))).toMatchObject({
      Firma: "–",
      Gewinnermittlung: "Bilanzierung (§ 242 HGB)",
      Versteuerung: "Soll (vereinbarte Entgelte)",
      Zeitraum: "15.01.2026–10.02.2026",
      Vergleich: "Kein Vergleich",
    });
  });

  it("Kleinunternehmer: statt Ist oder Soll, beim Wechsel im Zeitraum mit Regelbesteuerung", () => {
    const versteuerung = (kleinunternehmer: BwaExport["kleinunternehmer"]) =>
      bwaKopf({ ...beispiel, kleinunternehmer }).find((k) => k.label === "Versteuerung")?.wert;
    expect(versteuerung("ganz")).toBe("Kleinunternehmer (§ 19 UStG)");
    expect(versteuerung("teils")).toBe("zeitweise Kleinunternehmer (§ 19 UStG), sonst Regelbesteuerung");
  });

  it("Vorperiode im Kopf; kumulierter Vergleich nur beim Vorjahr", () => {
    const vorperiode = { ...beispiel, vergleichArt: "vorperiode" as const, vergleich: { von: "2026-02-01", bis: "2026-02-28" }, vergleichKumuliert: null };
    expect(bwaKopf(vorperiode).find((k) => k.label === "Vergleich")?.wert).toBe("Vorperiode: Februar 2026 (01.02.2026–28.02.2026)");
    expect(bwaSpalten(vorperiode)).toEqual({
      ...{ zeitraum: "Mär 2026", vergleich: "Feb 2026", kumuliert: "Kumuliert Jan–Mär 2026", vergleichKumuliert: null },
      ...{ richtung: null, offen: null },
    });
  });

  it("Hinweise: Unvollständiges, dann die anteilige AfA, nur wenn es sie gibt", () => {
    expect(bwaHinweise(beispiel)).toEqual([beispiel.unvollstaendig[0], BWA_AFA_ANTEILIG]);
    expect(bwaHinweise({ ...beispiel, unvollstaendig: [], afaAnteilig: false })).toEqual([]);
  });
});

describe("BWA als CSV", () => {
  const zeilen = (csv: string) => csv.replace(/^﻿/, "").split("\r\n");

  it("Kopf, Tabelle mit Vergleich, Kennzahlen, Kontennachweis mit Spalte „Zeile“ und Hinweise am Ende", () => {
    expect(zeilen(bwaToCsv(beispiel))).toEqual([
      "BWA März 2026;Einnahmen-Ausgaben-BWA",
      'Firma;"Muster; Design"',
      "Gewinnermittlung;Einnahmen-Überschuss-Rechnung (§ 4 Abs. 3 EStG)",
      "Kontenrahmen;SKR03",
      "Versteuerung;Ist (vereinnahmte Entgelte)",
      "Zeitraum;März 2026 (01.03.2026–31.03.2026)",
      "Kumuliert;1. Quartal 2026 (01.01.2026–31.03.2026)",
      "Vergleich;Vorjahreszeitraum: März 2025 (01.03.2025–31.03.2025)",
      "Stand;03.04.2026, vorläufig: spätere Buchungen ändern die Zahlen",
      "",
      "Position;Mär 2026 (EUR);Anteil (%);Mär 2025 (EUR);Abweichung (EUR);Abweichung (%);Kumuliert Jan–Mär 2026 (EUR);Kumuliert Jan–Mär 2025 (EUR)",
      "Erlöse aus betrieblicher Tätigkeit;1234,56;100,00;1000,00;234,56;23,46;3703,68;2000,00",
      // Leere Zeilen fehlen wie auf der Seite; ein Prozent ohne Wert bleibt leer
      "Raumkosten;400,00;81,25;500,00;-100,00;-20,00;1200,00;1000,00",
      "Summe der Kosten;492,30;100,00;500,00;-7,70;-1,54;1476,90;1000,00",
      "Vorläufiges betriebswirtschaftliches Ergebnis;-0,05;;0,00;-0,05;;-0,15;0,00",
      "",
      "Kennzahl;Mär 2026 (%);Mär 2025 (%);Berechnung",
      "Kostenquote;39,88;;Summe der Kosten in % der Erlöse",
      "",
      "Zeile;Konto;Bezeichnung;Mär 2026 (EUR);Vermerk",
      "Raumkosten;4210;Miete;400,00;",
      "Abschreibungen;4830;Abschreibungen auf Sachanlagen;92,30;",
      "Abschreibungen;;davon Kamera;50,00;anteilig",
      "",
      "Hinweise",
      expect.stringMatching(/^Erläuterung;Eigene Auswertung von Haben nach dem Aufbau der DATEV-Form 43/),
      "Anteil;Erlöse in % der Summe der Erlöse, Kosten in % der Summe der Kosten.",
      "Hinweis;1 Beleg im Zeitraum oder ohne Datum noch nicht gebucht; fehlt in den Kosten.".replace(/^Hinweis;(.*)$/, 'Hinweis;"$1"'),
      `Hinweis;"${BWA_AFA_ANTEILIG}"`,
      "",
    ]);
  });

  it("mit „Leere Zeilen anzeigen“ auch Zeilen, die überall 0 sind; ohne Vergleich ohne dessen Spalten", () => {
    const csv = zeilen(
      bwaToCsv({
        ...beispiel,
        leer: true,
        vergleichArt: "keiner",
        vergleich: null,
        vergleichKumuliert: null,
        kennzahlen: { ...beispiel.kennzahlen, vergleich: null },
      }),
    );
    expect(csv).toContain("Position;Mär 2026 (EUR);Anteil (%);Kumuliert Jan–Mär 2026 (EUR)");
    expect(csv).toContain("Material- und Wareneinkauf;0,00;;0,00");
    expect(csv).toContain("Kennzahl;Mär 2026 (%);Berechnung");
    expect(csv).toContain("Vergleich;Kein Vergleich");
  });

  it("Vergleich mit dem Plan: Richtung, Plan kumuliert und noch offen; nicht geplante Zeilen bleiben leer", () => {
    const mitPlan: BwaExport = {
      ...beispiel,
      vergleichArt: "plan",
      vergleich: beispiel.zeitraum,
      vergleichKumuliert: beispiel.kumuliert,
      vergleichHinweise: ["Hinweis zum Plan"],
      zeilen: [
        zeile("raum", "Raumkosten", "zeile", 60_000, 50_000, { plan: { richtung: { text: "Über Plan", bewertung: "schlechter" }, offen: 420_000 } }),
        zeile("vorsteuer", "Vorsteuer", "zeile", 1_900, null, { plan: { richtung: null, offen: null } }),
      ],
    };
    const csv = zeilen(bwaToCsv(mitPlan));
    expect(csv).toContain("Vergleich;Plan: März 2026 (01.03.2026–31.03.2026)");
    expect(csv).toContain(
      "Position;Mär 2026 (EUR);Anteil (%);Plan Mär 2026 (EUR);Abweichung (EUR);Abweichung (%);Zum Plan;Kumuliert Jan–Mär 2026 (EUR);Plan kumuliert Jan–Mär 2026 (EUR);Noch offen im Jahr (EUR)",
    );
    expect(csv).toContain("Raumkosten;600,00;;500,00;100,00;20,00;Über Plan;1800,00;1000,00;4200,00");
    expect(csv).toContain("Vorsteuer;19,00;;;;;;57,00;;");
    expect(csv).toContain("Kennzahl;Mär 2026 (%);Plan Mär 2026 (%);Berechnung");
    expect(csv.find((z) => z.startsWith("Erläuterung;"))).toContain("Ergebnis ohne Umsatzsteuer");
    expect(csv).toContain("Hinweis;Hinweis zum Plan");
  });

  it("Planherkunft: alle Bestandteile mit BWA-Zeile, Bezeichnung und Betrag, ohne Planvergleich unverändert", () => {
    const planHerkunft = {
      raum: [
        { herkunft: "Bisherige Buchungen 2025", bezeichnung: "", betrag: 30_000 },
        { herkunft: "Dauerbelege", bezeichnung: "Büromiete", betrag: 20_000 },
      ],
      erloese: [{ herkunft: "Von Hand", bezeichnung: "", betrag: 10_000 }],
    };
    const mitHerkunft = {
      ...beispiel,
      vergleichArt: "plan" as const,
      vergleich: beispiel.zeitraum,
      vergleichKumuliert: beispiel.kumuliert,
      planHerkunft,
    };
    const csv = zeilen(bwaToCsv(mitHerkunft));
    expect(csv).toContain("Planherkunft");
    expect(csv).toContain("Zeile;Herkunft;Bezeichnung;Plan (EUR)");
    expect(csv).toContain("Raumkosten;Bisherige Buchungen 2025;–;300,00");
    expect(csv).toContain("Raumkosten;Dauerbelege;Büromiete;200,00");
    expect(csv).toContain("Erlöse aus betrieblicher Tätigkeit;Von Hand;–;100,00");
    // Der Record steht absichtlich mit raum vor erloese; der Export folgt der Form.
    const block = csv.slice(csv.indexOf("Planherkunft")).join("\n");
    expect(block.indexOf("Erlöse aus betrieblicher Tätigkeit;Von Hand")).toBeLessThan(block.indexOf("Raumkosten;Bisherige Buchungen 2025"));

    const ohnePlan = { ...beispiel, planHerkunft };
    expect(bwaToCsv(ohnePlan)).toBe(bwaToCsv(beispiel));
    expect(bwaToCsv(ohnePlan)).not.toContain("Planherkunft");
    expect(bwaToCsv(beispiel)).not.toContain("Planherkunft");
  });

  it("Planherkunft folgt den exportierten BWA-Zeilen, mit Sichtbarkeit und Nullbeträgen", () => {
    const e: BwaExport = {
      ...beispiel,
      vergleichArt: "plan",
      vergleich: beispiel.zeitraum,
      vergleichKumuliert: beispiel.kumuliert,
      leer: false,
      zeilen: [
        zeile("erloese", "Erlöse", "zeile", 100, 100),
        zeile("material", "Material", "zeile", 0, 0),
        zeile("raum", "Raumkosten", "zeile", 20, 20),
        zeile("summeKosten", "Summe der Kosten", "summe", 0, 0),
      ],
      // Absichtlich entgegen der Form: raum → material → erloese. Die Summe hat keine Herkunft.
      planHerkunft: {
        raum: [
          { herkunft: "Raum null", bezeichnung: "", betrag: 0 },
          { herkunft: "Raum positiv", bezeichnung: "Miete", betrag: 20 },
        ],
        material: [{ herkunft: "Ausgeblendet", bezeichnung: "", betrag: 0 }],
        erloese: [{ herkunft: "Erlös", bezeichnung: "", betrag: 100 }],
      },
    };
    const kompakt = (x: BwaExport) => bwaPlanHerkunft(x).map((z) => [z.zeile, z.herkunft, z.bezeichnung, z.betrag]);

    expect(bwaExportZeilen(e).map((z) => z.key)).toEqual(["erloese", "raum", "summeKosten"]);
    expect(kompakt(e)).toEqual([
      ["Erlöse", "Erlös", "–", 100],
      ["Raumkosten", "Raum null", "–", 0],
      ["Raumkosten", "Raum positiv", "Miete", 20],
    ]);

    // Mit „Leere Zeilen anzeigen“ ist Material tatsächlich exportiert und steht in Formreihenfolge dazwischen.
    expect(bwaExportZeilen({ ...e, leer: true }).map((z) => z.key)).toEqual(["erloese", "material", "raum", "summeKosten"]);
    expect(kompakt({ ...e, leer: true })).toEqual([
      ["Erlöse", "Erlös", "–", 100],
      ["Material", "Ausgeblendet", "–", 0],
      ["Raumkosten", "Raum null", "–", 0],
      ["Raumkosten", "Raum positiv", "Miete", 20],
    ]);
  });

  it("eine echte manuelle Nullherkunft erreicht den gemeinsamen CSV-/PDF-Export", () => {
    const jahr = { von: "2026-01-01", bis: "2026-12-31" };
    const monate = planMonate(jahr);
    const planZeilen: PlanZeile[] = [
      { kostenart: "raum", herkunft: "hand", herkunftId: null, bezeichnung: "Nullplan", basis: null, betraege: Array<number>(12).fill(0), ausgenommen: null },
    ];
    const plan: PlanVergleichsbasis = {
      zeitraum: jahr,
      monate,
      zeilen: planZeilen,
      werte: planWerte(planZeilen, monate),
      basis: { von: "2025-01-01", bis: "2025-12-31" },
      regler: 0,
      reglerJeKostenart: {},
      zeitraumGeaendert: false,
    };
    const e: BwaExport = {
      ...beispiel,
      vergleichArt: "plan",
      vergleich: beispiel.zeitraum,
      vergleichKumuliert: beispiel.kumuliert,
      planHerkunft: herkunftAusPlan("form43", plan, beispiel.zeitraum),
    };
    expect(bwaPlanHerkunft(e)).toEqual([{ zeile: "Raumkosten", herkunft: "Von Hand", bezeichnung: "Nullplan", betrag: 0 }]);
    expect(zeilen(bwaToCsv(e))).toContain("Raumkosten;Von Hand;Nullplan;0,00");
  });

  it.each([
    ["plan", "Plan", "Kein Plan"],
    ["vorjahr", "Vorjahreszeitraum", "Andere Gewinnermittlung"],
    ["vorperiode", "Vorperiode", "Zu kurze Vorperiode"],
  ] as const)("entfällt der gewählte Vergleich (%s): Kopf und Hinweis nennen Art und Grund", (art, name, grund) => {
    const csv = zeilen(bwaToCsv({ ...beispiel, vergleichArt: art, vergleich: null, vergleichKumuliert: null, vergleichHinweise: [grund] }));
    expect(csv).toContain(`Vergleich;${name} entfällt, siehe Hinweise`);
    expect(csv).toContain(`Hinweis;${grund}`);
    expect(csv).toContain("Position;Mär 2026 (EUR);Anteil (%);Kumuliert Jan–Mär 2026 (EUR)");
  });

  it("die Überleitung „+ nicht abziehbare Ausgaben“ ohne „+ “, damit der Formelschutz kein Hochkomma davorsetzt", () => {
    const label = "+ nicht abziehbare Ausgaben (Bewirtung 30 %, Gewerbesteuer)";
    const csv = zeilen(
      bwaToCsv({
        ...beispiel,
        zeilen: [zeile("nichtAbziehbar", label, "zeile", 5_520, 0)],
        nachweis: [
          { key: "nichtAbziehbar", label, posten: [{ konto: "4650", bezeichnung: "Bewirtung", betrag: 5_520, vermerk: "nicht abziehbar" }], davon: [] },
        ],
      }),
    );
    expect(csv).toContain("nicht abziehbare Ausgaben (Bewirtung 30 %, Gewerbesteuer);55,20;;0,00;55,20;;165,60;0,00");
    expect(csv).toContain("nicht abziehbare Ausgaben (Bewirtung 30 %, Gewerbesteuer);4650;Bewirtung;55,20;nicht abziehbar");
    expect(csv.filter((z) => z.startsWith("'") || z.startsWith("+"))).toEqual([]);
  });

  it("Titel aus dem ausgeschriebenen Zeitraum wie auf der Seite", () => {
    expect(zeilen(bwaToCsv({ ...beispiel, form: "form01" }))[0]).toBe(`BWA ${bwaZeitraumText(beispiel.zeitraum)};Kurzfristige Erfolgsrechnung`);
  });
});

describe("Kumulierte Spalte", () => {
  it.each([
    [{ von: "2026-01-01", bis: "2026-01-31" }, "Kumuliert Jan 2026"],
    [{ von: "2026-01-01", bis: "2026-03-31" }, "Kumuliert Jan–Mär 2026"],
    [{ von: "2026-01-01", bis: "2026-12-31" }, "Kumuliert 2026"],
    [{ von: "2025-07-01", bis: "2026-04-30" }, "Kumuliert Jul 2025–Apr 2026"],
    [{ von: "2026-01-01", bis: "2026-03-15" }, "Kumuliert 01.01.–15.03.2026"],
  ])("%o: %s, nie als Quartal", (z, text) => {
    expect(bwaKumuliertText(z)).toBe(text);
  });
});

describe("Zeitraum als Text", () => {
  it.each([
    [{ von: "2027-07-01", bis: "2027-09-30" }, "3. Quartal 2027", "Q3/2027"],
    [{ von: "2027-03-01", bis: "2027-03-31" }, "März 2027", "Mär 2027"],
    [{ von: "2027-01-01", bis: "2027-12-31" }, "2027", "2027"],
    [{ von: "2027-01-01", bis: "2027-09-30" }, "01.01.2027–30.09.2027", "Jan–Sep 2027"],
    [{ von: "2027-03-01", bis: "2027-05-15" }, "01.03.2027–15.05.2027", "01.03.–15.05.2027"],
    [{ von: "2026-10-01", bis: "2027-03-31" }, "01.10.2026–31.03.2027", "Okt 2026–Mär 2027"],
    [{ von: "2026-03-01", bis: "2027-03-31" }, "01.03.2026–31.03.2027", "Mär 2026–Mär 2027"],
    [{ von: "2026-10-02", bis: "2027-03-31" }, "02.10.2026–31.03.2027", "02.10.2026–31.03.2027"],
    [{ von: "2026-10-01", bis: "2027-03-30" }, "01.10.2026–30.03.2027", "01.10.2026–30.03.2027"],
  ])("%o: %s, kurz %s", (z, lang, kurz) => {
    expect(bwaZeitraumText(z)).toBe(lang);
    expect(bwaZeitraumText(z, true)).toBe(kurz);
  });
});
