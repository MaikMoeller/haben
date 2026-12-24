import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { alsText, type Dezimal } from "./dezimal.ts";
import { PAP_2025 } from "./pap-2025.ts";
import { PAP_2026 } from "./pap-2026.ts";

const t = (...werte: Dezimal[]) => werte.map(alsText);

describe.each([PAP_2025, PAP_2026])("PAP $jahr gegen das amtliche XML", (p) => {
  const xml = readFileSync(new URL(p.quelle.datei, import.meta.url));
  const text = xml.toString("utf8");

  /** Die XML-Fassungen verwenden sowohl BigDecimal.valueOf(…) als auch new BigDecimal(…). */
  function zahlenIn(methode: string): string[] {
    const block = new RegExp(`<METHOD name="${methode}">([\\s\\S]*?)</METHOD>`).exec(text)?.[1];
    if (!block) throw new Error(`Methode ${methode} fehlt im PAP`);
    return [...block.matchAll(/(?:BigDecimal\.valueOf|new BigDecimal)\s*\(\s*([\d.]+)\s*\)/g)].map((treffer) => treffer[1]!);
  }

  it("ist die Datei, aus der übertragen wurde", () => {
    expect(createHash("sha256").update(xml).digest("hex")).toBe(p.quelle.sha256);
    expect(text).toContain(`<PAP name="Lohnsteuer${p.jahr}" version="${p.quelle.version}"`);
    expect(text).toContain(`Stand: ${p.quelle.stand}`);
  });

  it("MPARA: Beitragsbemessungsgrenzen, Beitragssätze, Grenzen Steuerklasse V/VI, Grundfreibetrag, Soli", () => {
    const rv = p.jahr === 2025 ? [p.BBGRV] : [p.BBGRVALV, p.AVSATZAN];
    const kvAg = p.jahr === 2025 ? [p.kvZusatzAg, p.kvSatzAnOhneZusatz] : [];
    const pv = p.jahr === 2025 ? [p.pvSatzAnSachsen, p.pvSatzAgSachsen, p.pvSatzAn, p.pvSatzAg] : [p.pvSatzAnSachsen, p.pvSatzAn];
    expect(zahlenIn("MPARA")).toEqual(
      t(
        ...rv,
        p.RVSATZAN,
        p.BBGKVPV,
        p.kvSatzAnOhneZusatz,
        ...kvAg,
        ...pv,
        p.pvZuschlagKinderlos,
        p.pvAbschlagJeKind,
        p.W1STKL5,
        p.W2STKL5,
        p.W3STKL5,
        p.GFB,
        p.SOLZFREI,
      ),
    );
  });

  it("MZTABFB: Pauschbeträge, Entlastungsbetrag und Freibeträge für Kinder", () => {
    const [anp, sap, efa, kfb, halb] = t(p.arbeitnehmerPauschbetrag, p.SAP, p.EFA, p.kinderfreibetrag, p.kinderfreibetragHalb);
    // Die 102 € und beide Nullsetzungen 2025 betreffen Versorgungsbezüge, die Haben nicht rechnet.
    const versorgung = p.jahr === 2025 ? ["102", "102", "0", "0"] : ["102", "102"];
    expect(zahlenIn("MZTABFB")).toEqual([...versorgung, anp, anp, sap, kfb, efa, sap, kfb, sap, kfb, sap, halb, sap]);
  });

  it("Vorsorgepauschale, Tarif, Steuerklassen V/VI und Solidaritätszuschlag", () => {
    if (p.jahr === 2025) {
      expect(zahlenIn("UPEVP")).toEqual(t(p.mindestvorsorgeSatz, p.hoechstbetragKlasse3, p.hoechstbetragVorsorge));
    } else {
      expect(zahlenIn("MVSPHB")).toEqual(t(p.hoechstbetragVorsorge, p.hoechstbetragVorsorge));
    }
    expect(zahlenIn(`UPTAB${p.jahr % 100}`)).toEqual(t(p.zone2Bis, ...p.zone2, p.zone3Bis, p.zone3Ab, ...p.zone3, p.zone4Bis, ...p.zone4, ...p.zone5));
    expect(zahlenIn("MST5_6")).toEqual(t(p.stkl5Satz42, p.stkl5Satz45, p.stkl5Satz42, p.stkl5Satz42));
    expect(zahlenIn("UP5_6")).toEqual(t(p.stkl5Oben, p.stkl5Unten, p.stkl5Mindest));
    expect(zahlenIn("MSOLZ")).toEqual(t(p.solzSatz, p.solzMilderung));
  });
});
