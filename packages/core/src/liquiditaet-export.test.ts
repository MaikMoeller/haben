import { describe, expect, it } from "vitest";
import {
  HORIZONTE,
  LIQUIDITAET_QUELLEN,
  SICHERHEITEN,
  anzahlBekannterKonten,
  kontenAnzahlText,
  liquiditaetsVorschau,
  mindestbestandHinweisTexte,
  vorschauKennzahlen,
  liquiditaetZeitraumText,
  type LiquiditaetsPosten,
  type Vorschau,
} from "./liquiditaet.ts";
import {
  RUECKBLICK_LEER,
  abweichungText,
  aufnahmeNichtGefundenText,
  mitVorzeichen,
  rueckblick,
  rueckblickGruendeFussnote,
  rueckblickGruendeText,
  rueckblickGruendeZeilen,
  rueckblickKennzahlen,
  type Rueckblick,
} from "./liquiditaet-rueckblick.ts";
import { ohnePlanpostenText } from "./liquiditaet-planposten.ts";
import { szenarioHinweisText, szenarioKundeName } from "./liquiditaet-szenario.ts";
import {
  liquiditaetKopf,
  liquiditaetToCsv,
  postenSicherheitText,
  rueckblickKopf,
  rueckblickToCsv,
  type LiquiditaetExport,
  type RueckblickExport,
} from "./liquiditaet-export.ts";

/*
 * Export der Liquiditätsvorschau und des Rückblicks (#2539): geteilte Texte von Seite und Datei, Kopf und CSV.
 * Alle Daten sind erfunden.
 */

const posten = (extra: Partial<LiquiditaetsPosten> = {}): LiquiditaetsPosten => ({
  datum: "2026-12-01",
  richtung: "ein",
  betrag: 3000_00,
  text: "RE-2026-0012 · Muster GmbH",
  quelle: { art: "rechnung", id: "r1" },
  sicherheit: "erwartet",
  ...extra,
});

const vorschau = (eingang = "2026-12-01"): Vorschau =>
  liquiditaetsVorschau({
    heute: "2026-11-20",
    horizont: "13w",
    start: 1000_00,
    posten: [posten({ datum: eingang }), posten({ datum: "2026-12-10", richtung: "aus", betrag: 1500_00, text: "Miete" })],
  });

const csvZeilen = (csv: string) =>
  csv
    .replace(/^\ufeff/, "")
    .trimEnd()
    .split("\r\n");

describe("liquiditaetZeitraumText (von der Seite in den Kern gezogen)", () => {
  it("Woche kurz, ganzer Monat mit Namen, angeschnittener Monat mit beiden Tagen", () => {
    expect(liquiditaetZeitraumText({ von: "2026-11-20", bis: "2026-11-22" }, "woche")).toBe("20.11.–22.11.");
    expect(liquiditaetZeitraumText({ von: "2026-12-01", bis: "2026-12-31" }, "monat")).toBe("Dezember 2026");
    expect(liquiditaetZeitraumText({ von: "2026-11-20", bis: "2026-11-30" }, "monat")).toBe("20.11.–30.11.2026");
  });
});

describe("Kennzahlen der Vorschau", () => {
  it("zählt die Konten mit bekanntem Stand ohne Rücklage und sagt das Zahlwort", () => {
    expect(
      anzahlBekannterKonten([
        { zweck: "giro", stand: 100 },
        { zweck: "ruecklage", stand: 50 },
        { zweck: "giro", stand: null },
      ]),
    ).toBe(1);
    expect(kontenAnzahlText(1)).toBe("1 Konto");
    expect(kontenAnzahlText(3)).toBe("3 Konten");
  });

  it("bildet die vier Karten der Seite, mit den Szenario-Werten darunter", () => {
    const basis = vorschau();
    const mit = vorschau("2027-01-04");
    const ohne = vorschauKennzahlen(basis, null, { kontenAnzahl: 2, ruecklage: 500_00 });
    expect(ohne.map((k) => k.label)).toEqual(["Kontostand heute", "Tiefpunkt", "Am Ende", "Rücklage"]);
    expect(ohne[0]).toEqual({ label: "Kontostand heute", wert: 1000_00, detail: "2 Konten", szenario: null });
    expect(ohne[1]?.detail).toBe("am 20.11.2026");
    expect(ohne[1]?.szenario).toBeNull();
    expect(ohne[3]).toEqual({ label: "Rücklage", wert: 500_00, detail: "nicht im Kontostand", szenario: null });
    const beide = vorschauKennzahlen(basis, mit, { kontenAnzahl: 1, ruecklage: 0 });
    expect(beide[0]?.detail).toBe("1 Konto");
    expect(beide[1]?.szenario).toEqual({ wert: mit.tiefpunkt.stand, detail: "am 10.12.2026" });
    expect(beide[2]?.szenario).toEqual({ wert: mit.ende, detail: "am 18.02.2027" });
    expect(beide[3]?.szenario).toBeNull();
  });
});

describe("Mindestbestand-Hinweis als Text", () => {
  const basis = vorschau();
  it("nichts ohne Mindestbestand und nichts, solange der Stand darüber bleibt", () => {
    expect(mindestbestandHinweisTexte(basis, null, null)).toEqual([]);
    expect(mindestbestandHinweisTexte(basis, null, 1)).toEqual([]);
  });
  it("nennt Tag, Stand und Fehlbetrag, im Szenario mit Vorsatz", () => {
    const texte = mindestbestandHinweisTexte(basis, vorschau("2027-01-04"), 2000_00);
    expect(texte[0]).toBe("Kontostand unterschreitet Mindestbestand am 20.11.2026. Erwartet 1.000,00 €, 1.000,00 € unter dem Mindestbestand von 2.000,00 €.");
    expect(texte[1]).toMatch(/^Im Szenario: Kontostand unterschreitet Mindestbestand am /);
    expect(mindestbestandHinweisTexte(basis, null, 2000_00)).toHaveLength(1);
  });
});

describe("Szenario-Texte", () => {
  it("nennt den Kunden, auch alle und einen ohne Eingänge", () => {
    const kunden = [{ id: "k1", name: "Muster GmbH" }];
    expect(szenarioKundeName(kunden, "alle")).toBe("Alle Kunden");
    expect(szenarioKundeName(kunden, "k1")).toBe("Muster GmbH");
    expect(szenarioKundeName(kunden, "weg")).toBe("Kunde ohne Eingänge");
  });

  it("stellt den Satz der Seite ohne Präfix, mit Planposten und Eingängen nach dem Ende", () => {
    expect(szenarioHinweisText({ kunde: { name: "Muster GmbH", tage: 30 }, bis: "2027-02-18", nachDemEnde: { anzahl: 0, betrag: 0 } })).toBe(
      "Muster GmbH, Zahlung 30 Tage später.",
    );
    expect(
      szenarioHinweisText({
        kunde: { name: "Alle Kunden", tage: 1 },
        ohne: "ohne Planposten „Laptop“",
        bis: "2027-02-18",
        nachDemEnde: { anzahl: 2, betrag: 500_00 },
      }),
    ).toBe(
      "Alle Kunden, Zahlung 1 Tag später; ohne Planposten „Laptop“. 2 Eingänge über 500,00 € kommen dadurch erst nach dem 18.02.2027 und fehlen im Stand am Ende.",
    );
    expect(szenarioHinweisText({ ohne: "ohne Planposten", bis: "2027-02-18", nachDemEnde: { anzahl: 1, betrag: 100_00 } })).toBe(
      "ohne Planposten. Ein Eingang über 100,00 € kommt dadurch erst nach dem 18.02.2027 und fehlt im Stand am Ende.",
    );
  });

  it("benennt den weggelassenen Planposten beim Text und allgemein ohne Treffer", () => {
    expect(ohnePlanpostenText([{ id: "p1", text: "Laptop" }], "p1")).toBe("ohne Planposten „Laptop“");
    expect(ohnePlanpostenText([{ id: "p1", text: "Laptop" }], "alle")).toBe("ohne Planposten");
  });
});

describe("Sicherheit eines Postens als Text", () => {
  it("nennt die Stufe und die Zeichen der Seite", () => {
    expect(postenSicherheitText(posten())).toBe(SICHERHEITEN.erwartet);
    expect(postenSicherheitText(posten({ sicherheit: "fest", privat: true }))).toBe("fest, privat");
    expect(postenSicherheitText(posten({ ueberfaellig: true, faellig: "2026-10-25" }))).toBe("erwartet, überfällig (fällig 25.10.2026)");
    expect(postenSicherheitText(posten({ datum: "2026-11-01", ueberfaellig: true }))).toBe("erwartet, überfällig (fällig 01.11.2026)");
  });
});

describe("Kopf und CSV der Vorschau", () => {
  const kennzahlen = vorschauKennzahlen(vorschau(), vorschau("2027-01-04"), { kontenAnzahl: 2, ruecklage: 500_00 });
  const beispiel: LiquiditaetExport = {
    firma: "Muster; Design",
    stand: "2026-11-20",
    horizont: "13w",
    bis: "2027-02-18",
    annahmen: { ueberfaellige: true, skonto: false, zahlungsverhalten: true },
    szenarioText: "Muster GmbH, Zahlung 30 Tage später.",
    kennzahlen,
    raster: "woche",
    zeitraeume: [
      {
        text: "20.11.–22.11.",
        anfang: 1000_00,
        eingaenge: 3000_00,
        ausgaenge: -1500_00,
        ende: 2500_00,
        endeOhneSzenario: 2500_00,
        tiefpunkt: 1000_00,
        tiefpunktDatum: "2026-11-20",
      },
      {
        text: "23.11.–29.11.",
        anfang: 2500_00,
        eingaenge: 0,
        ausgaenge: 0,
        ende: 2500_00,
        endeOhneSzenario: 2500_00,
        tiefpunkt: 2500_00,
        tiefpunktDatum: "2026-11-23",
      },
    ],
    gesamt: {
      anfang: 1000_00,
      eingaenge: 3000_00,
      ausgaenge: -1500_00,
      ende: 2500_00,
      endeOhneSzenario: 2500_00,
      tiefpunkt: 1000_00,
      tiefpunktDatum: "2026-11-20",
    },
    posten: [
      { datum: "2026-12-01", text: "RE-2026-0012 · Muster GmbH", quelle: LIQUIDITAET_QUELLEN.rechnung, sicherheit: "erwartet", betrag: 3000_00 },
      { datum: "2026-12-10", text: "Miete", quelle: LIQUIDITAET_QUELLEN.beleg, sicherheit: "fest, privat", betrag: -1500_00 },
    ],
    hinweise: ["Für Geschäftskonto kennt Haben keinen Kontostand; er fehlt im Startwert."],
  };

  it("Kopf mit Firma, Horizont samt Tagen, Stand, Annahmen und Szenario", () => {
    expect(liquiditaetKopf(beispiel)).toEqual([
      { label: "Firma", wert: "Muster; Design" },
      { label: "Horizont", wert: `13 Wochen (20.11.2026–18.02.2027)` },
      { label: "Stand", wert: "20.11.2026, vorläufig: neue Posten und Buchungen ändern die Vorschau" },
      { label: "Annahmen", wert: "überfällige Forderungen eingerechnet; Verbindlichkeiten zur Fälligkeit; Zahlungsverhalten eingerechnet" },
      { label: "Szenario", wert: "Muster GmbH, Zahlung 30 Tage später." },
    ]);
    expect(liquiditaetKopf({ ...beispiel, szenarioText: null })).toContainEqual({ label: "Szenario", wert: "keins" });
    expect(liquiditaetKopf({ ...beispiel, firma: "" })[0]).toEqual({ label: "Firma", wert: "–" });
    expect(liquiditaetKopf({ ...beispiel, annahmen: { ueberfaellige: false, skonto: true, zahlungsverhalten: false } })).toContainEqual({
      label: "Annahmen",
      wert: "ohne überfällige Forderungen; Verbindlichkeiten zum Skonto-Termin; ohne Zahlungsverhalten",
    });
  });

  it("CSV: Kopf, Kennzahlen mit Szenario-Spalten, Verlauf mit Gesamt, Posten mit ISO-Datum, Hinweise", () => {
    const zeilen = csvZeilen(liquiditaetToCsv(beispiel));
    expect(zeilen[0]).toBe(`Liquiditätsvorschau ${HORIZONTE["13w"].label};"Muster; Design"`);
    expect(zeilen).toContain('Firma;"Muster; Design"');
    expect(zeilen).toContain("Szenario;Muster GmbH, Zahlung 30 Tage später.");
    expect(zeilen).toContain("Kennzahl;Euro;Anmerkung;Im Szenario (Euro);Anmerkung im Szenario");
    expect(zeilen).toContain("Kontostand heute;1000,00;2 Konten;;");
    expect(zeilen).toContain("Woche;Anfang (EUR);Eingänge (EUR);Ausgänge (EUR);Ende (EUR);Tiefster Stand (EUR);Tiefster Stand am;Ende ohne Szenario (EUR)");
    expect(zeilen).toContain("20.11.–22.11.;1000,00;3000,00;-1500,00;2500,00;1000,00;2026-11-20;2500,00");
    expect(zeilen).toContain("23.11.–29.11.;2500,00;0,00;0,00;2500,00;2500,00;2026-11-23;2500,00");
    expect(zeilen).toContain("Gesamt;1000,00;3000,00;-1500,00;2500,00;1000,00;2026-11-20;2500,00");
    expect(zeilen).toContain("Datum;Posten;Quelle;Sicherheit;Betrag (EUR)");
    expect(zeilen).toContain("2026-12-01;RE-2026-0012 · Muster GmbH;Rechnung;erwartet;3000,00");
    expect(zeilen).toContain("2026-12-10;Miete;Beleg;fest, privat;-1500,00");
    expect(zeilen).toContain("Hinweise");
    expect(zeilen).toContain('Hinweis;"Für Geschäftskonto kennt Haben keinen Kontostand; er fehlt im Startwert."');
  });

  it("CSV ohne Szenario lässt die Szenario-Spalten weg", () => {
    const csv = liquiditaetToCsv({ ...beispiel, szenarioText: null, kennzahlen: vorschauKennzahlen(vorschau(), null, { kontenAnzahl: 2, ruecklage: 500_00 }) });
    expect(csv).not.toContain("Im Szenario (Euro)");
    expect(csv).not.toContain("Ende ohne Szenario (EUR)");
    expect(csv).toContain("Szenario;keins");
    expect(csv).toContain("Kennzahl;Euro;Anmerkung");
  });
});

describe("Rückblick: Kennzahlen, Gründe, leerer Zustand", () => {
  // Aufnahme vom 09.12. über drei Tage, tatsächliche Bewegungen am 09.12., bekannt bis 10.12.
  const aufnahme = {
    datum: "2026-12-09",
    start: 10000_00,
    tage: [10000_00, 11000_00, 12000_00],
    wochen: [{ von: "2026-12-09", bis: "2026-12-09", quellen: { rechnung: 500_00 } }],
  };
  const r: Rueckblick = rueckblick({
    aufnahme,
    start: 9000_00,
    bewegungen: [
      { datum: "2026-12-09", gruppe: "rechnungen", betrag: 500_00 },
      { datum: "2026-12-09", gruppe: "offen", betrag: -200_00 },
    ],
    bekanntBis: "2026-12-10",
    raster: "woche",
  });

  it("Kennzahlen vom letzten bekannten Tag, vorher null", () => {
    expect(rueckblickKennzahlen({ ...r, tage: [] })).toBeNull();
    expect(rueckblickKennzahlen(r)).toEqual([
      { label: "Vorhergesagt", wert: 11000_00, detail: "für den 10.12.2026" },
      { label: "Tatsächlich", wert: 9300_00, detail: "am 10.12.2026" },
      { label: "Abweichung", wert: -1700_00, detail: "Kontostand niedriger als vorhergesagt" },
    ]);
  });

  it("mitVorzeichen und abweichungText wie auf der Seite", () => {
    expect(mitVorzeichen(4590)).toBe("+45,90 €");
    expect(mitVorzeichen(-4590)).toBe("-45,90 €");
    expect(mitVorzeichen(0)).toBe("0,00 €");
    expect(abweichungText(0)).toBe("wie vorhergesagt");
    expect(abweichungText(-1)).toBe("niedriger als vorhergesagt");
    expect(abweichungText(1)).toBe("höher als vorhergesagt");
  });

  it("Gründe: größte Abweichung im Satz, Fußnote und Zeilen mit Startstand", () => {
    const g = r.gruende!;
    expect(g).not.toBeNull();
    expect(g.bis).toBe("2026-12-09");
    expect(rueckblickGruendeText(g)).toBe("Größte Abweichung: Noch nicht zugeordnet. Der Kontostand liegt dadurch 200,00 € niedriger als vorhergesagt.");
    expect(rueckblickGruendeFussnote("2026-12-10", g.bis)).toBe(
      "Gezählt sind nur ganze Wochen, die Kennzahlen oben reichen bis 10.12.2026. Zu ihrer Gruppe zählt eine Zahlung, sobald sie im Bankabgleich zugeordnet ist.",
    );
    expect(rueckblickGruendeFussnote(g.bis, g.bis)).toBe(
      "Gezählt sind nur ganze Wochen. Zu ihrer Gruppe zählt eine Zahlung, sobald sie im Bankabgleich zugeordnet ist.",
    );
    const zeilen = rueckblickGruendeZeilen(g, r.start);
    expect(zeilen[0]).toEqual({
      label: "Startstand",
      erwartet: 10000_00,
      tatsaechlich: 9000_00,
      abweichung: -1000_00,
      hint: "Stand vor der Aufnahme nachträglich geändert",
    });
    expect(zeilen.map((z) => z.label)).toEqual(["Startstand", "Noch nicht zugeordnet", "Rechnungen"]);
    // Ohne Abweichung des Startstands fehlt die Zeile
    expect(rueckblickGruendeZeilen({ ...g, start: 0 }, { erwartet: 10000_00, tatsaechlich: 10000_00 })[0]?.label).not.toBe("Startstand");
    // Alles wie vorhergesagt und nur der Startstand
    expect(rueckblickGruendeText({ ...g, zeilen: [], start: 0 })).toBe("Es kam alles wie vorhergesagt.");
    expect(rueckblickGruendeText({ ...g, zeilen: [], start: 5 })).toBe("Nur der Startstand wich ab.");
  });

  it("leerer Zustand und nicht gefundene Aufnahme als Text", () => {
    expect(RUECKBLICK_LEER.titel).toBe("Noch nichts zu vergleichen");
    expect(RUECKBLICK_LEER.absaetze[0]).toContain("einmal je Woche");
    expect(aufnahmeNichtGefundenText("2020-01-06", "2026-12-09")).toBe("Eine Aufnahme vom 06.01.2020 gibt es nicht; hier steht die vom 09.12.2026.");
  });
});

describe("Kopf und CSV des Rückblicks", () => {
  const aufnahme = {
    datum: "2026-12-09",
    start: 10000_00,
    tage: [10000_00, 11000_00],
    wochen: [{ von: "2026-12-09", bis: "2026-12-09", quellen: { rechnung: 500_00 } }],
  };
  const r: Rueckblick = rueckblick({
    aufnahme,
    start: 9000_00,
    bewegungen: [{ datum: "2026-12-09", gruppe: "rechnungen", betrag: 500_00 }],
    bekanntBis: "2026-12-09",
    raster: "woche",
  });
  const g = r.gruende!;
  const beispiel: RueckblickExport = {
    firma: "Mustermann IT",
    stand: "2026-12-30",
    aufnahme: "2026-12-09",
    konten: ["Geschäftskonto", "Steuerkonto"],
    raster: "woche",
    bis: r.bis,
    leer: null,
    kennzahlen: rueckblickKennzahlen(r),
    gruende: {
      bis: g.bis,
      text: rueckblickGruendeText(g),
      fussnote: rueckblickGruendeFussnote("2026-12-09", g.bis),
      zeilen: rueckblickGruendeZeilen(g, r.start),
      abweichung: g.abweichung,
    },
    zeitraeume: r.zeitraeume.map((z) => ({
      text: liquiditaetZeitraumText(z, "woche"),
      stichtagText: z.stichtag !== z.bis ? `Stand ${z.stichtag.split("-").reverse().join(".").slice(0, 6)}` : null,
      erwartet: z.erwartet,
      tatsaechlich: z.tatsaechlich,
      abweichung: z.abweichung,
    })),
    hinweise: ["Der Vergleich reicht bis 29.12.2026, so weit gehen die Umsätze von Geschäftskonto."],
  };

  it("Kopf mit Firma, Aufnahme, Konten, Raster und Stand", () => {
    expect(rueckblickKopf(beispiel)).toEqual([
      { label: "Firma", wert: "Mustermann IT" },
      { label: "Aufnahme", wert: "09.12.2026" },
      { label: "Konten", wert: "Geschäftskonto und Steuerkonto" },
      { label: "Vergleich je", wert: "Woche" },
      { label: "Stand", wert: "30.12.2026" },
    ]);
    expect(rueckblickKopf({ ...beispiel, raster: "monat" })).toContainEqual({ label: "Vergleich je", wert: "Monat" });
    const leer = rueckblickKopf({ ...beispiel, aufnahme: null, konten: [] });
    expect(leer).toContainEqual({ label: "Aufnahme", wert: "noch keine Aufnahme" });
    expect(leer).toContainEqual({ label: "Konten", wert: "–" });
  });

  it("CSV mit Kennzahlen, Gründen, Vergleich je Woche samt ‚noch nicht bekannt‘ und Hinweisen", () => {
    const mitUnbekannt: RueckblickExport = {
      ...beispiel,
      zeitraeume: [...beispiel.zeitraeume, { text: "10.12.–16.12.", stichtagText: null, erwartet: 12000_00, tatsaechlich: null, abweichung: null }],
    };
    const zeilen = csvZeilen(rueckblickToCsv(mitUnbekannt));
    expect(zeilen[0]).toBe("Rückblick 09.12.2026;Mustermann IT");
    expect(zeilen).toContain("Aufnahme;09.12.2026");
    expect(zeilen).toContain("Konten;Geschäftskonto und Steuerkonto");
    expect(zeilen).toContain("Kennzahl;Euro;Anmerkung");
    expect(zeilen).toContain("Vorhergesagt;10000,00;für den 09.12.2026");
    expect(zeilen).toContain("Woher die Abweichung bis 09.12.2026 kommt");
    expect(zeilen).toContain("Gruppe;Vorhergesagt (EUR);Tatsächlich (EUR);Abweichung (EUR);Anmerkung");
    expect(zeilen).toContain("Startstand;10000,00;9000,00;-1000,00;Stand vor der Aufnahme nachträglich geändert");
    expect(zeilen).toContain("Abweichung am 09.12.2026;;;-1000,00;");
    expect(zeilen).toContain("Vergleich je Woche");
    expect(zeilen).toContain("Kontostand am letzten Tag des Zeitraums, vorhergesagt am 09.12.2026.");
    expect(zeilen).toContain("Woche;Vorhergesagt (EUR);Tatsächlich (EUR);Abweichung (EUR)");
    expect(zeilen).toContain("09.12.–10.12. (Stand 09.12.);10000,00;9500,00;-500,00");
    expect(zeilen).toContain("10.12.–16.12.;12000,00;noch nicht bekannt;–");
    expect(zeilen).toContain("Hinweise");
    expect(zeilen).toContain("Hinweis;Der Vergleich reicht bis 29.12.2026, so weit gehen die Umsätze von Geschäftskonto.");
  });

  it("CSV im leeren Zustand nennt ‚Noch nichts zu vergleichen‘ mit den Absätzen der Seite", () => {
    const csv = rueckblickToCsv({
      firma: "Mustermann IT",
      stand: "2026-12-30",
      aufnahme: null,
      konten: [],
      raster: "woche",
      bis: null,
      leer: RUECKBLICK_LEER,
      kennzahlen: null,
      gruende: null,
      zeitraeume: [],
      hinweise: [],
    });
    expect(csv).toContain("Rückblick;Mustermann IT");
    expect(csv).toContain("Aufnahme;noch keine Aufnahme");
    expect(csv).toContain("Noch nichts zu vergleichen");
    expect(csv).toContain(RUECKBLICK_LEER.absaetze[0]!);
    expect(csv).toContain(RUECKBLICK_LEER.absaetze[1]!);
    expect(csv).not.toContain("Vergleich je Woche");
  });
});
