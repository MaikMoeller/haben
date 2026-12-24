import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { KapgSteuern } from "@haben/core";
import { AbschlussAblauf, abschlussLage, abschlussStand, type AbschlussDaten, type AbschlussLage } from "./AbschlussAblauf.tsx";

/** Ein Jahr, das bereit zum Abschluss ist: keine Fehler, Angaben gespeichert, nichts mehr zurückzustellen */
const bereit: AbschlussLage = {
  year: 2025,
  closed: false,
  fehler: 0,
  steuern: { gespeichert: true, rueckstellungOffen: false },
  ebilanzErledigt: false,
  hinterlegung: { frist: "2026-12-31", fristAbgelaufen: false },
  hinterlegt: false,
};

describe("Ablauf des Jahresabschlusses (#2115)", () => {
  it("offen: zuerst die offenen Punkte, die den Abschluss sperren", () => {
    expect(abschlussStand({ ...bereit, fehler: 2 })).toEqual({
      schritt: 1,
      naechster: { text: "2 offene Punkte klären", ziel: "issues-heading" },
      ausschuettung: false,
    });
    expect(abschlussStand({ ...bereit, fehler: 1, steuern: { gespeichert: false, rueckstellungOffen: false } }).naechster?.text).toBe("Offenen Punkt klären");
  });

  it("offen: dann Hebesatz und Vorträge speichern und die Rückstellungen buchen", () => {
    expect(abschlussStand({ ...bereit, steuern: { gespeichert: false, rueckstellungOffen: false } })).toEqual({
      schritt: 2,
      naechster: { text: "Hebesatz und Verlustvorträge speichern", ziel: "steuern-heading" },
      ausschuettung: false,
    });
    expect(abschlussStand({ ...bereit, steuern: { gespeichert: true, rueckstellungOffen: true } }).naechster?.text).toBe("Steuerrückstellungen buchen");
  });

  it("offen und bereit: abschließen, wenn die Steuerberatung freigegeben hat", () => {
    expect(abschlussStand(bereit)).toEqual({
      schritt: 3,
      naechster: { text: "2025 abschließen, sobald die Steuerberatung den Abschluss freigegeben hat", ziel: "close-heading" },
      ausschuettung: false,
    });
  });

  it("abgeschlossen: die E-Bilanz senden, mit der Frist der Hinterlegung; ab hier nennt der Satz die Ausschüttung", () => {
    // Gibt die Steuerberatung die E-Bilanz ab, bleibt der Ablauf hier stehen; die Frist der Hinterlegung geht so nicht verloren
    expect(abschlussStand({ ...bereit, closed: true })).toEqual({
      schritt: 4,
      naechster: { text: "E-Bilanz an das Finanzamt senden", ziel: "ebilanz-heading", frist: "hinterlegen bis 31.12.2026" },
      ausschuettung: true,
    });
    expect(abschlussStand({ ...bereit, closed: true, hinterlegung: { frist: "2025-12-31", fristAbgelaufen: true } }).naechster?.frist).toBe(
      "die Frist der Hinterlegung lief am 31.12.2025 ab",
    );
  });

  it("E-Bilanz gesendet: Hinterlegen bleibt offen, der Satz nennt nur die Frist", () => {
    const gesendet = { ...bereit, closed: true, ebilanzErledigt: true };
    expect(abschlussStand(gesendet)).toEqual({
      schritt: 5,
      naechster: { text: "Bilanz beim Unternehmensregister hinterlegen", ziel: "hinterlegung-heading", frist: "bis 31.12.2026" },
      ausschuettung: true,
    });
    expect(abschlussStand({ ...gesendet, hinterlegung: { frist: "2025-12-31", fristAbgelaufen: true } }).naechster?.frist).toBe(
      "die Frist lief am 31.12.2025 ab",
    );
  });

  it("abgeschlossen ohne Hebesatz und Vorträge (#2119): Steuern ist wieder dran, Abschließen bleibt erledigt", () => {
    const ohne = { ...bereit, closed: true, steuern: { gespeichert: false, rueckstellungOffen: false } };
    expect(abschlussStand(ohne)).toEqual({
      schritt: 2,
      erledigt: [true, false, true, false, false],
      naechster: { text: "Hebesatz und Verlustvorträge speichern", ziel: "steuern-heading" },
      ausschuettung: true,
    });
    expect(abschlussStand({ ...ohne, ebilanzErledigt: true }).erledigt).toEqual([true, false, true, true, false]);
    expect(abschlussStand({ ...ohne, ebilanzErledigt: true, hinterlegt: true }).erledigt).toEqual([true, false, true, true, true]);
  });

  it("E-Bilanz erledigt und hinterlegt (#2174): alle Schritte erledigt, der Satz nennt nur noch die Ausschüttung", () => {
    expect(abschlussStand({ ...bereit, closed: true, ebilanzErledigt: true, hinterlegt: true })).toEqual({
      schritt: null,
      naechster: null,
      ausschuettung: true,
    });
  });

  it("hinterlegt, E-Bilanz noch offen (#2174): „Hinterlegen“ erledigt, der Satz nennt keine Frist der Hinterlegung mehr", () => {
    expect(abschlussStand({ ...bereit, closed: true, hinterlegt: true })).toEqual({
      schritt: 4,
      erledigt: [true, true, true, false, true],
      naechster: { text: "E-Bilanz an das Finanzamt senden", ziel: "ebilanz-heading" },
      ausschuettung: true,
    });
  });

  it("zeigt die fünf Schritte und verlinkt den nächsten auf seinen Abschnitt", () => {
    // Vor dem Abschluss, ohne Link zu den Ausschüttungen: der braucht den Router
    const markup = renderToStaticMarkup(createElement(AbschlussAblauf, { data: { ...daten, status: null } }));
    expect(markup).toContain('aria-label="Ablauf des Jahresabschlusses"');
    expect(markup.match(/<li/g)).toHaveLength(5);
    expect(markup.match(/\(erledigt\)/g)).toHaveLength(2);
    expect(markup).toMatch(/<li aria-current="step">.*Abschließen<\/li>/);
    expect(markup).toContain('Nächster Schritt: <a href="#close-heading">2025 abschließen, sobald die Steuerberatung den Abschluss freigegeben hat</a>');
    expect(markup).not.toContain("Ausschüttung");
  });
});

/** Steuern mit Rückstellung, wie die Seite sie lädt; nur `rueckstellung` zählt für den Ablauf */
const steuern = (kst: number, gewst: number) => ({ gespeichert: true, steuern: { rueckstellung: { kst, gewst } } as unknown as KapgSteuern });
const daten: AbschlussDaten = {
  year: 2025,
  status: { closedAt: "2026-03-01T10:00:00Z" },
  issues: [],
  afaBuchen: null,
  steuern: steuern(0, 0),
  ebilanz: { sent: { createdAt: "2026-04-01T10:00:00Z" }, vermerk: null },
  hinterlegung: { frist: "2026-12-31", fristAbgelaufen: false, hinterlegt: null },
};

describe("Stand aus den geladenen Daten (#2115)", () => {
  it("liest Abschluss, gesendete E-Bilanz und Frist", () => {
    expect(abschlussLage(daten)).toEqual({ ...bereit, closed: true, ebilanzErledigt: true });
    expect(abschlussLage({ ...daten, status: null, ebilanz: { sent: null, vermerk: null }, hinterlegung: null })).toMatchObject({
      closed: false,
      ebilanzErledigt: false,
      hinterlegung: null,
      hinterlegt: false,
    });
  });

  it("zählt die außerhalb übermittelte E-Bilanz wie eine gesendete und liest den Vermerk der Hinterlegung (#2174)", () => {
    const vermerk = { datum: "2026-07-20", note: null };
    const lage = abschlussLage({
      ...daten,
      ebilanz: { sent: null, vermerk },
      hinterlegung: { frist: "2026-12-31", fristAbgelaufen: false, hinterlegt: { datum: "2026-08-01", note: null } },
    });
    expect(lage).toMatchObject({ ebilanzErledigt: true, hinterlegt: true });
    expect(abschlussStand(lage).schritt).toBeNull();
  });

  it("zählt nur Fehler als offene Punkte, einen Hinweis nicht", () => {
    const issues = [{ tone: "fehler" }, { tone: "hinweis" }, { tone: "fehler" }];
    expect(abschlussLage({ ...daten, issues }).fehler).toBe(2);
    expect(abschlussLage({ ...daten, issues: [{ tone: "hinweis" }] }).fehler).toBe(0);
  });

  it("zählt fehlende AfA nicht, wenn der Abschluss sie mitbucht (#3545)", () => {
    const issues = [{ tone: "fehler", afa: true as const }];
    expect(abschlussLage({ ...daten, issues, afaBuchen: { mitAbschluss: true } }).fehler).toBe(0);
    expect(abschlussLage({ ...daten, issues, afaBuchen: { mitAbschluss: false } }).fehler).toBe(1);
  });

  it("sieht eine Rückstellung als offen, solange Körperschaft- oder Gewerbesteuer zu buchen ist, eine Erstattung nicht", () => {
    expect(abschlussLage({ ...daten, steuern: steuern(120_000, 0) }).steuern.rueckstellungOffen).toBe(true);
    expect(abschlussLage({ ...daten, steuern: steuern(0, 50_000) }).steuern.rueckstellungOffen).toBe(true);
    expect(abschlussLage({ ...daten, steuern: steuern(-30_000, 0) }).steuern.rueckstellungOffen).toBe(false);
    expect(abschlussLage({ ...daten, steuern: { gespeichert: false, steuern: null } }).steuern).toEqual({ gespeichert: false, rueckstellungOffen: false });
  });
});
