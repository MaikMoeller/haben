import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { naechsterSchritt, Reihenfolge, SentPill } from "./Reihenfolge.tsx";
import type { Data } from "./typen.ts";

const offen = { sent: null, submitted: null, issues: [] };
const gesendet = { sent: { createdAt: "2026-03-01T10:00:00Z" }, submitted: null, issues: [] };
const vermerkt = (amount: number | null) => ({ sent: null, submitted: { filedOn: "2026-02-10", amount }, issues: [] });
// Kleinunternehmer ab 2024: der Fehlerhinweis lässt sich nicht klären, die Erklärung ist nicht geschuldet (§ 18 Abs. 3 UStG)
const ustNichtGeschuldet = {
  sent: null,
  submitted: null,
  issues: [{ tone: "fehler", text: "Als Kleinunternehmer gibst du ab 2024 keine Umsatzsteuererklärung mehr ab" }],
  geschuldet: false,
};
const fehler = { sent: null, submitted: null, issues: [{ tone: "fehler", text: "Steuernummer fehlt" }] };
// Einzelunternehmen: die Seite lädt den Gewinn für die Einkommensteuer mit, aber keine Erklärung dazu (#2739)
const estGewinn = { einkunftsart: "selbstaendig", taetigkeit: "IT-Beratung", gewinn: 100_00, issues: [] };
const stand = (ust: object, euer: object) => ({ ust, euer, est: estGewinn, kapg: null, gbr: null }) as unknown as Data;

describe("naechsterSchritt", () => {
  const teile = (ust: object, euer: object) => ({ ust, euer }) as Parameters<typeof naechsterSchritt>[0];

  it("beginnt bei der Umsatzsteuer", () => {
    expect(naechsterSchritt(teile(offen, offen))).toEqual({ id: "ust", text: "Umsatzsteuer prüfen und übermitteln" });
  });

  it("überspringt übermittelte und vermerkte Erklärungen", () => {
    expect(naechsterSchritt(teile(vermerkt(null), offen))?.id).toBe("euer");
    expect(naechsterSchritt(teile(gesendet, offen))?.id).toBe("euer");
  });

  it("verlangt bei einem Fehler zuerst, die Hinweise zu klären", () => {
    expect(naechsterSchritt(teile(gesendet, fehler))).toEqual({ id: "euer", text: "Hinweise zur Anlage EÜR klären" });
  });

  it("zählt einen bloßen Hinweis nicht als Fehler", () => {
    const hinweis = { ...offen, issues: [{ tone: "hinweis", text: "Voranmeldung fehlt" }] };
    expect(naechsterSchritt(teile(hinweis, offen))?.text).toBe("Umsatzsteuer prüfen und übermitteln");
  });

  it("überspringt die nicht geschuldete Umsatzsteuererklärung eines Kleinunternehmers, die EÜR wird der nächste Schritt", () => {
    expect(naechsterSchritt(teile(ustNichtGeschuldet, offen))).toEqual({ id: "euer", text: "Anlage EÜR prüfen und übermitteln" });
  });

  it("meldet nichts, wenn beide erledigt sind", () => {
    expect(naechsterSchritt(teile(gesendet, vermerkt(null)))).toBeNull();
  });
});

describe("Reihenfolge", () => {
  const html = (data: Data) => renderToStaticMarkup(createElement(Reihenfolge, { data }));

  it("nummeriert Umsatzsteuer und EÜR und nennt den nächsten Schritt, die Einkommensteuer ist keine Erklärung in Haben (#2739)", () => {
    const markup = html(stand(gesendet, offen));
    expect(markup).toMatch(/<ol class="reihenfolge">/);
    const ust = markup.indexOf('href="#ust"');
    const euer = markup.indexOf('href="#euer"');
    expect(ust).toBeGreaterThan(-1);
    expect(euer).toBeGreaterThan(ust);
    expect(markup).not.toContain('<a href="#est">Einkommensteuer</a>');
    expect(markup).toContain('Nächster Schritt:</strong> <a href="#euer">Anlage EÜR prüfen und übermitteln</a>');
  });

  it("zeigt den vermerkten Betrag und, wenn alles erledigt ist, verweist für die Einkommensteuer auf Mein ELSTER", () => {
    const markup = html(stand(vermerkt(123456), gesendet));
    expect(markup).toContain("1.234,56");
    expect(markup).not.toContain("Nächster Schritt");
    expect(markup).toContain("Alle Erklärungen sind abgegeben.");
    expect(markup).toContain("Die Einkommensteuererklärung gibst du in Mein ELSTER ab");
  });

  it("nennt bei nicht geschuldeter Umsatzsteuer die EÜR als nächsten Schritt", () => {
    expect(html(stand(ustNichtGeschuldet, offen))).toContain('Nächster Schritt:</strong> <a href="#euer">Anlage EÜR prüfen und übermitteln</a>');
    const fertig = html(stand(ustNichtGeschuldet, gesendet));
    expect(fertig).toContain("Alle Erklärungen sind abgegeben.");
    expect(fertig).not.toContain("Nächster Schritt");
  });

  it("sagt bei der nicht geschuldeten Umsatzsteuererklärung „Keine Erklärung nötig“ statt „Noch nicht übermittelt“", () => {
    const markup = html(stand(ustNichtGeschuldet, offen));
    expect(markup).toMatch(
      /<span class="status status-ok status-inline"><span class="status-label"><span class="status-text">Keine Erklärung nötig<\/span><\/span>/,
    );
    expect(markup.match(/Noch nicht übermittelt/g)).toHaveLength(1);
    // Trotzdem übermittelt (etwa auf Aufforderung des Finanzamts): der Stand der Sendung
    expect(html(stand({ ...ustNichtGeschuldet, sent: gesendet.sent }, offen))).toContain("Übermittelt am 01.03.2026");
  });

  it("führt zum Gewinn für die Einkommensteuer und zum Verlauf", () => {
    const markup = html(stand(offen, offen));
    expect(markup).toContain('href="#est"');
    expect(markup).toContain('href="#verlauf"');
    expect(markup).not.toContain('href="#vast"');
  });
});

describe("Reihenfolge der GmbH (#2115)", () => {
  const kapgOffen = { sent: null, issues: [] };
  const kapgGesendet = { sent: { createdAt: "2026-05-04T10:00:00Z" }, issues: [] };
  const kapgFehler = { sent: null, issues: [{ tone: "fehler", text: "Hebesatz und Verlustvorträge fehlen; sie stehen beim Jahresabschluss." }] };
  const gmbh = (ust: object, kst: object, gewst: object) => ({ ust, kapg: { kst, gewst } }) as unknown as Data;
  const html = (data: Data) => renderToStaticMarkup(createElement(Reihenfolge, { data }));

  it("nummeriert Umsatz-, Körperschaft- und Gewerbesteuer, ohne EÜR und Einkommensteuer", () => {
    const markup = html(gmbh(gesendet, kapgOffen, kapgOffen));
    const ust = markup.indexOf('href="#ust"');
    const kst = markup.indexOf('href="#kst"');
    const gewst = markup.indexOf('href="#gewst"');
    expect(ust).toBeGreaterThan(-1);
    expect(kst).toBeGreaterThan(ust);
    expect(gewst).toBeGreaterThan(kst);
    expect(markup).not.toContain('href="#euer"');
    expect(markup).not.toContain('href="#est"');
    expect(markup).toContain("Übermittelt am 01.03.2026");
    expect(markup.match(/Noch nicht übermittelt/g)).toHaveLength(2);
    expect(markup).toContain('Nächster Schritt:</strong> <a href="#kst">Körperschaftsteuer prüfen und übermitteln</a>');
  });

  it("verlangt bei einem Fehler zuerst die Hinweise und meldet am Ende alle drei abgegeben", () => {
    expect(html(gmbh(gesendet, kapgGesendet, kapgFehler))).toContain('<a href="#gewst">Hinweise zur Gewerbesteuer klären</a>');
    const fertig = html(gmbh(gesendet, kapgGesendet, kapgGesendet));
    expect(fertig).toContain("Übermittelt am 04.05.2026");
    expect(fertig).toContain("Alle drei Erklärungen sind abgegeben.");
    expect(fertig).not.toContain("Nächster Schritt");
  });

  it("geht nach dem Vermerk der Körperschaftsteuer zur Gewerbesteuer weiter und zählt vermerkte als abgegeben (#2174)", () => {
    const kapgVermerkt = { sent: null, submitted: { filedOn: "2026-07-15", amount: null }, issues: [] };
    const markup = html(gmbh(gesendet, kapgVermerkt, kapgOffen));
    expect(markup).toContain("Außerhalb abgegeben am 15.07.2026");
    expect(markup).toContain('Nächster Schritt:</strong> <a href="#gewst">Gewerbesteuer prüfen und übermitteln</a>');
    const fertig = html(gmbh(gesendet, kapgVermerkt, kapgVermerkt));
    expect(fertig).toContain("Alle drei Erklärungen sind abgegeben.");
    expect(fertig).not.toContain("Nächster Schritt");
  });

  it("führt zu den Angaben und zum Verlauf", () => {
    const markup = html(gmbh(offen, kapgOffen, kapgOffen));
    expect(markup).toContain('href="#kapg-angaben"');
    expect(markup).toContain('href="#verlauf"');
  });
});

// Die GbR hat keinen Gewinn für eine eigene Einkommensteuer, die Seite lädt `est: null`; die Gewinnanteile stehen unter Feststellung (#639)
describe("Reihenfolge der GbR (#639)", () => {
  const gbr = (ust: object, euer: object) => ({ ust, euer, est: null, kapg: null, gbr: { rows: [] } }) as unknown as Data;
  const html = (data: Data) => renderToStaticMarkup(createElement(Reihenfolge, { data }));

  it("nummeriert Umsatzsteuer und Anlage EÜR, ohne Einkommensteuer, und führt zur Feststellung", () => {
    const markup = html(gbr(gesendet, offen));
    expect(markup.indexOf('href="#euer"')).toBeGreaterThan(markup.indexOf('href="#ust"'));
    expect(markup).not.toContain('href="#est"');
    expect(markup).toContain('href="#feststellung"');
    // Haben sendet die Anlage EÜR der GbR nicht: abgeben in Mein ELSTER, dann vermerken
    expect(markup).toContain('Nächster Schritt:</strong> <a href="#euer">Anlage EÜR in Mein ELSTER abgeben und vermerken</a>');
    expect(markup).not.toContain("prüfen und übermitteln");
  });

  it("verlangt auch in der GbR bei einem Fehler zuerst die Hinweise", () => {
    expect(html(gbr(gesendet, fehler))).toContain('<a href="#euer">Hinweise zur Anlage EÜR klären</a>');
  });

  it("meldet beide abgegeben, ohne „drei“, und nennt die Feststellungserklärung, die Haben nicht führt", () => {
    const fertig = html(gbr(gesendet, vermerkt(null)));
    expect(fertig).toContain("Alle Erklärungen sind abgegeben.");
    expect(fertig).toContain("Die Feststellungserklärung gibst du in Mein ELSTER ab; Haben führt sie nicht als Pflicht.");
    expect(fertig).not.toContain("Nächster Schritt");
    // Im Einzelunternehmen steht der Satz nicht
    expect(html(stand(gesendet, vermerkt(null)))).not.toContain("Feststellungserklärung");
  });
});

// Dieselbe Pille steht neben dem Titel der Umsatzsteuererklärung, auch bei GmbH und UG; sie bekommt den ganzen Teil der Daten
describe("SentPill", () => {
  const html = (teil: object) => renderToStaticMarkup(createElement(SentPill, { teil } as never));

  it("liest Sendung, Vermerk und ob die Erklärung geschuldet ist aus dem Teil der Daten", () => {
    expect(html(ustNichtGeschuldet)).toContain("Keine Erklärung nötig");
    expect(html(offen)).toContain("Noch nicht übermittelt");
    expect(html(vermerkt(null))).toContain("Außerhalb abgegeben am 10.02.2026");
  });
});

describe("Reihenfolge im bilanzierenden Einzelunternehmen (#418)", () => {
  it("verlangt keine Anlage EÜR und verlinkt nur tatsächlich vorhandene Abschnitte", () => {
    const data = { ust: gesendet, euer: offen, kapg: null, gbr: null, est: estGewinn, gewinnermittlung: "bilanz" } as unknown as Data;
    const markup = renderToStaticMarkup(createElement(Reihenfolge, { data }));
    expect(markup).not.toContain('href="#euer"');
    expect(markup).not.toContain("Anlage EÜR");
    expect(markup).not.toContain("Nächster Schritt");
    expect(markup).toContain('href="#est"');
  });
});
