import { laufzeitVerhaeltnis, UNGEWOEHNLICHES_XML } from "@haben/core/laufzeit-vergleich";
import { describe, expect, it } from "vitest";
import { checkXml } from "./fake-client.ts";
import { buildPostfachAnfrageXml, buildPostfachBestaetigungXml, parsePostfachAntwort, testabruf, postfachDateiname } from "./postfach.ts";
import { datenartVersionFromXml, hasTestmerker } from "./xml.ts";

const base = { datenlieferant: "Max Muster", herstellerId: "74931", produktVersion: "0.1.0", test: true };

describe("Postfach-XML", () => {
  it("baut die PostfachAnfrage Version 32", () => {
    const xml = buildPostfachAnfrageXml(base);
    expect(checkXml(xml)).toBeUndefined();
    expect(datenartVersionFromXml(xml)).toBe("PostfachAnfrage_32");
    expect(hasTestmerker(xml)).toBe(true);
    expect(xml).toContain("<Verfahren>ElsterDatenabholung</Verfahren>");
    expect(xml).toContain(`<Empfaenger id="L">CS</Empfaenger>`);
    expect(xml).toContain(`<PostfachAnfrage einschraenkung="alle" max="1000">`);
    expect(xml).toContain(`<DatenartBereitstellung name="DivaBescheidESt"/>`);
    expect(xml).not.toContain("<Ziel>");
  });

  it("baut die PostfachBestaetigung", () => {
    const xml = buildPostfachBestaetigungXml(["a1", "b&2"], { ...base, test: false });
    expect(checkXml(xml)).toBeUndefined();
    expect(datenartVersionFromXml(xml)).toBe("PostfachBestaetigung_32");
    expect(hasTestmerker(xml)).toBe(false);
    expect(xml).toContain(`<Bereitstellung id="a1"/>`);
    expect(xml).toContain(`<Bereitstellung id="b&amp;2"/>`);
    expect(() => buildPostfachBestaetigungXml([], base)).toThrow();
  });

  it("setzt beim Testabruf den Postfach-Testmerker 700000001 in Anfrage und Bestätigung", () => {
    expect(buildPostfachAnfrageXml(base)).toContain("<Testmerker>700000001</Testmerker>");
    expect(buildPostfachBestaetigungXml(["a1"], base)).toContain("<Testmerker>700000001</Testmerker>");
  });

  it("ordnet nur PostfachAnfragen mit Testmerker als Testabruf ein", () => {
    expect(testabruf("postfach", buildPostfachAnfrageXml(base))).toBe(true);
    expect(testabruf("postfach", buildPostfachAnfrageXml({ ...base, test: false }))).toBe(false);
    expect(testabruf("ustva", buildPostfachAnfrageXml(base))).toBe(false);
  });
});

describe("parsePostfachAntwort", () => {
  const antwort = `<?xml version="1.0" encoding="UTF-8"?>
<Elster xmlns="http://www.elster.de/elsterxml/schema/v11"><DatenTeil><Nutzdatenblock><Nutzdaten>
<da:Datenabholung xmlns:da="http://finkonsens.de/elster/elsterdatenabholung/v3" version="32"><da:PostfachAnfrage>
  <da:DatenartBereitstellung name="ESB" anzahltreffer="0"/>
  <da:DatenartBereitstellung name="DivaBescheidESt" anzahltreffer="2">
    <da:Bereitstellung id="X1" groesse="1234">
      <da:Meta name="veranlagungszeitraum">2024</da:Meta>
      <da:Meta name="steuernummer">2836216146249</da:Meta>
      <da:Meta name="bescheiddatum">2025-06-30</da:Meta>
      <da:Anhang><da:Dateibezeichnung>Bescheid ESt</da:Dateibezeichnung><da:Dateityp>application/pdf</da:Dateityp><da:DateiReferenzId>R1</da:DateiReferenzId><da:DateiGroesse>1000</da:DateiGroesse></da:Anhang>
      <da:Anhang><da:Dateibezeichnung>Erläuterungen</da:Dateibezeichnung><da:Dateityp>text/xml</da:Dateityp><da:DateiReferenzId>R2</da:DateiReferenzId><da:DateiGroesse>234</da:DateiGroesse></da:Anhang>
    </da:Bereitstellung>
    <da:Bereitstellung id="X2" groesse="10">
      <da:Anhang><da:Dateibezeichnung>Ohne Referenz</da:Dateibezeichnung></da:Anhang>
    </da:Bereitstellung>
  </da:DatenartBereitstellung>
</da:PostfachAnfrage></da:Datenabholung></Nutzdaten></Nutzdatenblock></DatenTeil></Elster>`;

  it("liest Bereitstellungen, Metadaten und Anhänge", () => {
    expect(parsePostfachAntwort(antwort)).toEqual([
      {
        id: "X1",
        datenart: "DivaBescheidESt",
        groesse: 1234,
        veranlagungszeitraum: "2024",
        steuernummer: "2836216146249",
        bescheiddatum: "2025-06-30",
        anhaenge: [
          { dateibezeichnung: "Bescheid ESt", dateityp: "application/pdf", referenzId: "R1", groesse: 1000 },
          { dateibezeichnung: "Erläuterungen", dateityp: "text/xml", referenzId: "R2", groesse: 234 },
        ],
      },
      { id: "X2", datenart: "DivaBescheidESt", groesse: 10, veranlagungszeitraum: "", steuernummer: "", bescheiddatum: "", anhaenge: [] },
    ]);
  });

  // Erfunden nach SSb ElsterDatenabholung V32 (Kap. 9.3); die Meta-Elemente stehen laut datenabholung_32.xsd in MetaInformationen
  const diva2 = (meta: string) => `<Elster><Datenabholung version="32"><PostfachAnfrageAntwort>
  <DatenartBereitstellung name="DivaBescheidESt" anzahltreffer="1"><Bereitstellungen>
    <Bereitstellung id="X3" groesse="10"><MetaInformationen>${meta}</MetaInformationen></Bereitstellung>
  </Bereitstellungen></DatenartBereitstellung>
</PostfachAnfrageAntwort></Datenabholung></Elster>`;

  it.each(["true", "false", ""])("liest aenderungsdokument=„%s“ und die Unterfallart, wie ELSTER sie liefert", (wert) => {
    const [bereitstellung] = parsePostfachAntwort(diva2(`<Meta name="unterfallart">10</Meta><Meta name="aenderungsdokument">${wert}</Meta>`));
    expect(bereitstellung).toMatchObject({ unterfallart: "10", aenderungsdokument: wert });
  });

  it("lässt nicht gelieferte Metadaten weg, statt sie leer zu füllen", () => {
    const [bereitstellung] = parsePostfachAntwort(diva2(`<Meta name="bescheiddatum">20250630</Meta>`));
    expect(bereitstellung?.unterfallart).toBeUndefined();
    expect(bereitstellung?.aenderungsdokument).toBeUndefined();
  });

  it("kommt mit leerer Antwort zurecht", () => {
    expect(parsePostfachAntwort("")).toEqual([]);
    expect(parsePostfachAntwort("<Elster/>")).toEqual([]);
  });

  it.each(UNGEWOEHNLICHES_XML)("liest eine Antwort mit %s nicht viel langsamer und mit demselben Ergebnis", (_, ungewoehnlich, gewoehnlich) => {
    const mit = (zusatz: string) => antwort.replace("</da:PostfachAnfrage>", `${zusatz}</da:PostfachAnfrage>`);
    expect(parsePostfachAntwort(mit(ungewoehnlich))).toEqual(parsePostfachAntwort(antwort));
    expect(laufzeitVerhaeltnis(parsePostfachAntwort, mit(ungewoehnlich), mit(gewoehnlich))).toBeLessThan(10);
  });

  it("baut Dateinamen wie viking", () => {
    expect(postfachDateiname({ veranlagungszeitraum: "2024" }, { dateibezeichnung: "Bescheid ESt", dateityp: "application/pdf" })).toBe(
      "Bescheid_ESt_2024.pdf",
    );
    expect(postfachDateiname({ veranlagungszeitraum: "" }, { dateibezeichnung: "", dateityp: "x/y" })).toBe("Dokument.bin");
  });
});
