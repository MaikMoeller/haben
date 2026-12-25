import { buildEuerXml, elsterDecimal } from "@haben/elster";
import { describe, expect, it } from "vitest";
import { euerZeilen, euerZeilenFuerListe, type EuerZeilenQuelle } from "./euer-zeilen.ts";

const kz = (zeilen: { kz: string }[]) => zeilen.map((z) => z.kz);

const quelle = (figures: EuerZeilenQuelle["figures"], betrag: number, year = 2025): EuerZeilenQuelle => ({
  year,
  figures,
  tagespauschaleAusschluss: { betrag },
});

/**
 * Der Befund aus dem Abnahmelauf (#3151): Arbeitszimmer über zwölf Monate (1.260,00 €) und drei Homeoffice-Tage im
 * Dezember (18,00 €). Die Tagespauschale des Dezembers fällt mit dem Arbeitszimmer zusammen (§ 4 Abs. 5 Satz 1 Nr. 6c
 * Satz 3 EStG) und geht deshalb nicht in die Anlage EÜR; `buildEuerXml` lässt das Element dann weg
 * (euer-erklaerung.test.ts, „lässt die Tagespauschale ganz weg“).
 */
const tf9 = quelle({ arbeitszimmer: 126_000, tagespauschale: 1_800 }, 1_800, 2025);

describe("Zeilen der Anlage EÜR für die Anzeige", () => {
  it("führt die Feldkennung der Tagespauschale nicht, wenn sie ganz ausgeschlossen ist (#3151)", () => {
    const zeilen = euerZeilenFuerListe(tf9);
    expect(kz(zeilen.ausgaben)).toContain("E6003101");
    expect(kz(zeilen.ausgaben)).not.toContain("E6006405");
    // Der Betrag steht vollständig beim Arbeitszimmer; der Ausschluss kürzt nur die Tagespauschale
    expect(zeilen.ausgaben.find((z) => z.kz === "E6003101")?.amount).toBe(126_000);
  });

  it("zeigt bei teilweisem Ausschluss den gekürzten Betrag (#3151)", () => {
    const zeilen = euerZeilen(quelle({ arbeitszimmer: 63_000, tagespauschale: 14_400 }, 7_200, 2025), ["arbeitszimmer", "tagespauschale"]);
    expect(zeilen.map((z) => [z.kz, z.amount])).toEqual([
      ["E6003101", 63_000],
      ["E6006405", 7_200],
    ]);
  });

  it("führt Aufwendungen neben der Jahrespauschale nach dem Gewinn, nicht bei den Betriebsausgaben (#2944)", () => {
    const zeilen = euerZeilenFuerListe(
      quelle({ arbeitszimmer: 126_000, arbeitszimmerNichtAbziehbar: 30_000, bewirtungNichtAbziehbar: 3_000, gewerbesteuerNichtAbziehbar: 4_000 }, 0),
    );
    expect(kz(zeilen.ausgaben)).toEqual(["E6003101"]);
    expect(zeilen.privat.map((z) => [z.kz, z.amount])).toEqual([
      ["E6004101", 3_000],
      ["E6005102", 30_000],
      ["E6004301", 4_000],
      ["E6006601", 0],
      ["E6006701", 0],
    ]);
  });

  it("lässt die Figuren roh, damit der Hinweis beide Beträge nennen kann (#2391)", () => {
    const figuren = { arbeitszimmer: 63_000, tagespauschale: 14_400 };
    euerZeilenFuerListe(quelle(figuren, 7_200, 2025));
    expect(figuren).toEqual({ arbeitszimmer: 63_000, tagespauschale: 14_400 });
  });

  /**
   * Der zweite Blocker aus Runde 1 (#3151): Für 2023 hatte die Tagespauschale noch kein eigenes Feld; das XML trägt sie
   * mit dem Arbeitszimmer in E6003101 und schreibt E6006405 nie (euer-erklaerung.test.ts, „trägt 2023 den Altfall“ und
   * „trägt 2023 bei teilweisem Ausschluss den Rest … in E6003101“). Die Liste muss dieselbe Faltung zeigen.
   */
  it("faltet die Tagespauschale für 2023 wie das XML nach E6003101 (#3151)", () => {
    // Ohne Arbeitszimmer: die ganze Tagespauschale steht 2023 in E6003101, nicht in E6006405
    const ohneArbeitszimmer = euerZeilenFuerListe(quelle({ tagespauschale: 126_000 }, 0, 2023));
    expect(ohneArbeitszimmer.ausgaben.map((z) => [z.kz, z.amount])).toEqual([["E6003101", 126_000]]);

    // Teilweiser Ausschluss: 630,00 € Arbeitszimmer und 72,00 € verbleibende Tagespauschale in derselben Zeile
    const mitBeiden = euerZeilenFuerListe(quelle({ arbeitszimmer: 63_000, tagespauschale: 14_400 }, 7_200, 2023));
    expect(mitBeiden.ausgaben.map((z) => [z.kz, z.amount])).toEqual([["E6003101", 70_200]]);
    expect(kz(mitBeiden.ausgaben)).not.toContain("E6006405");
  });

  it("lässt für 2023 bei vollem Ausschluss nichts von der Tagespauschale stehen (#3151)", () => {
    const zeilen = euerZeilenFuerListe(quelle({ arbeitszimmer: 126_000, tagespauschale: 1_800 }, 1_800, 2023));
    expect(zeilen.ausgaben.map((z) => [z.kz, z.amount])).toEqual([["E6003101", 126_000]]);
  });

  it("führt die Tagespauschale ab 2024 in ihrer eigenen Zeile, wenn sie bleibt", () => {
    const zeilen = euerZeilenFuerListe(quelle({ tagespauschale: 126_000 }, 0, 2024));
    expect(zeilen.ausgaben.map((z) => [z.kz, z.amount])).toEqual([["E6006405", 126_000]]);
  });

  it("nimmt Entnahmen und Einlagen auch mit 0,00 € in die nachrichtlichen Zeilen", () => {
    const zeilen = euerZeilenFuerListe(quelle({}, 0, 2025));
    expect(zeilen.privat.map((z) => [z.kz, z.amount])).toEqual([
      ["E6006601", 0],
      ["E6006701", 0],
    ]);
    expect(zeilen.ausgaben).toEqual([]);
    expect(zeilen.einnahmen).toEqual([]);
  });

  /**
   * Der direkte Vergleich mit der Übermittlung: dieselbe Zeile in der Liste, dieselbe Feldkennung und derselbe Betrag im
   * XML — für 2023, 2024 und 2025. Ohne diesen Fall belegte die Liste nur ihre eigenen Erwartungen; hier entscheidet
   * `buildEuerXml`, was gelten soll (#3151).
   */
  it("nennt dieselbe Feldkennung und denselben Betrag wie das übermittelte XML, für 2023 wie ab 2024 (#3151)", () => {
    const umschlag = {
      steuernummer13: "1234567890123",
      bundesland: "BW",
      absender: { name: "Testbetrieb", strasse: "Teststr. 1", plz: "12345", ort: "Teststadt" },
      herstellerId: "74931",
      produktVersion: "0.1.0",
      test: true,
      allgemein: { artDesBetriebs: "Testbetrieb", einkunftsart: "gewerbe" as const },
      anlagen: [],
    };
    const faelle: { figures: EuerZeilenQuelle["figures"]; ausschluss: number }[] = [
      // Der Befund: Arbeitszimmer über zwölf Monate, drei Homeoffice-Tage im Dezember, die ganz zusammenfallen
      { figures: { arbeitszimmer: 126_000, tagespauschale: 1_800 }, ausschluss: 1_800 },
      // Teilweiser Ausschluss: 630,00 € Arbeitszimmer, von 144,00 € Tagespauschale bleiben 72,00 €
      { figures: { arbeitszimmer: 63_000, tagespauschale: 14_400 }, ausschluss: 7_200 },
      // Kein Arbeitszimmer: die ganze Tagespauschale bleibt
      { figures: { tagespauschale: 126_000 }, ausschluss: 0 },
    ];
    const imXml = (xml: string, kz: string) => {
      const wert = new RegExp(`<${kz}>([^<]*)</${kz}>`).exec(xml)?.[1];
      return wert === undefined ? null : wert;
    };
    for (const year of [2023, 2024, 2025]) {
      for (const fall of faelle) {
        const xml = buildEuerXml({ ...umschlag, year, figures: fall.figures, tagespauschaleAusschluss: fall.ausschluss });
        const zeilen = euerZeilenFuerListe(quelle(fall.figures, fall.ausschluss, year));
        const ausDerListe = ["E6003101", "E6006405"]
          .map((kz) => [kz, zeilen.ausgaben.find((z) => z.kz === kz)?.amount ?? null] as const)
          .filter(([, betrag]) => betrag !== null)
          .map(([kz, betrag]) => [kz, elsterDecimal(betrag!)]);
        const ausDemXml = ["E6003101", "E6006405"].map((kz) => [kz, imXml(xml, kz)] as const).filter(([, betrag]) => betrag !== null);
        expect(ausDerListe, `${year}: ${JSON.stringify(fall.figures)}`).toEqual(ausDemXml);
      }
    }
  });
});
