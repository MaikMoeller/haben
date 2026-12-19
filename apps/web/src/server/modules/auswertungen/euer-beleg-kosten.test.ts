import type { EuerKontoBetrag } from "@haben/core";
import { describe, expect, it } from "vitest";
import { belegKostenwirkungen } from "./euer-beleg-kosten.ts";

const konto = (betrag: number): EuerKontoBetrag => ({ kontenrahmen: "SKR03", konto: "4530", zeile: "ausgabe:kfzBetrieb", betrag });
const teil = (kost1: string | null, betrag: number, kost2: string | null = null) => ({ kost1, kost2, betrag });
const ereignis = (id: string, betrag: number, reversesId: string | null = null) => ({ id, reversesId, konten: [konto(betrag)] });

describe("Kostenstellenanteile über mehrere Belegzahlungen (#2521)", () => {
  it("verteilt zwei Raten je Cent über den Jahreswechsel und kehrt die ursprüngliche Rate um", () => {
    const summe = { ...konto(2), kostenanteile: [teil("A", 1), teil(null, 1, "B")] };
    const raten = belegKostenwirkungen(
      [summe],
      [
        ereignis("Dezember", 1),
        ereignis("Januar", 1),
        ereignis("Aufhebung im Februar", -1, "Dezember"),
        ereignis("Ohne Wirkung", 0),
        ereignis("Ersatzzahlung im März", 1),
      ],
    );
    expect(raten.get("Dezember")).toEqual([{ ...konto(1), kostenanteile: [teil("A", 1)] }]);
    expect(raten.get("Januar")).toEqual([{ ...konto(1), kostenanteile: [teil(null, 1, "B")] }]);
    expect(raten.get("Aufhebung im Februar")).toEqual([{ ...konto(-1), kostenanteile: [teil("A", -1)] }]);
    expect(raten.get("Ohne Wirkung")).toEqual([konto(0)]);
    expect(raten.get("Ersatzzahlung im März")).toEqual([{ ...konto(1), kostenanteile: [teil("A", 1)] }]);
  });

  it("übernimmt die bereits gerundeten Netto- und Vorsteuerbeträge ohne Steuerzuordnung zu erfinden", () => {
    const vorsteuer = (betrag: number): EuerKontoBetrag => ({ kontenrahmen: "SKR03", konto: "1576", zeile: "vorsteuer", betrag });
    const summe = { ...konto(86), kostenanteile: [teil("A", 51), teil("B", 35)] };
    const grundlage = [summe, vorsteuer(7)];
    const raten = belegKostenwirkungen(grundlage, [
      { id: "Teil 1", reversesId: null, konten: [konto(51), vorsteuer(5)] },
      { id: "Teil 2", reversesId: null, konten: [konto(35), vorsteuer(2)] },
      { id: "Aufhebung", reversesId: "Teil 1", konten: [konto(-51), vorsteuer(-5)] },
    ]);
    expect(raten.get("Teil 1")).toEqual([{ ...konto(51), kostenanteile: [teil("A", 30), teil("B", 21)] }, vorsteuer(5)]);
    expect(raten.get("Teil 2")).toEqual([{ ...konto(35), kostenanteile: [teil("A", 21), teil("B", 14)] }, vorsteuer(2)]);
    expect(raten.get("Aufhebung")).toEqual([{ ...konto(-51), kostenanteile: [teil("A", -30), teil("B", -21)] }, vorsteuer(-5)]);
  });

  it("hält die amtliche Wirkung auch bei einer abweichenden oder nicht nachvollziehbaren Aufhebung ein", () => {
    const summe = { ...konto(2), kostenanteile: [teil("A", 1), teil("B", 1)] };
    const raten = belegKostenwirkungen(
      [summe],
      [ereignis("Zahlung", 1), ereignis("Aufhebung", -2, "Zahlung"), ereignis("Übernommene Aufhebung", -1, "unbekannt")],
    );
    expect(raten.get("Aufhebung")).toEqual([{ ...konto(-2), kostenanteile: [teil("A", -1), teil(null, -1)] }]);
    expect(raten.get("Übernommene Aufhebung")).toEqual([{ ...konto(-1), kostenanteile: [teil(null, -1)] }]);
  });
});
