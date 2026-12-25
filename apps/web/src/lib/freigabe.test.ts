import { describe, expect, it } from "vitest";
import { abschlussText, aufteilen, ergebnisText, freigabeWeg, laufName, ohneMailGruppen, pruefText, zusammen } from "./freigabe.ts";

const entwurf = (id: string, weitere: object = {}) => ({
  id,
  kunde: `Kunde ${id}`,
  kennung: id,
  net: 10_000,
  tax: 1_900,
  gross: 11_900,
  zahlungsart: "ueberweisung" as const,
  ...weitere,
});
const geprueft = (id: string, weitere: object = {}) => ({ id, version: "v", grund: null, mailGrund: null, ...weitere });

describe("Freigabe eines Laufs (#2638)", () => {
  const entwuerfe = [entwurf("1"), entwurf("2"), entwurf("3")];
  const pruefung = [geprueft("1"), geprueft("2", { grund: "Keine Positionen" }), geprueft("3", { mailGrund: "Der Kunde hat keine E-Mail-Adresse." })];

  it("ein Entwurf ohne E-Mail-Adresse ist nur ohne Versand wählbar", () => {
    const ohne = aufteilen(entwuerfe, pruefung, false);
    expect(ohne.waehlbar.map((e) => e.id)).toEqual(["1", "3"]);
    expect(ohne.ausgeschlossen.map((e) => [e.id, e.grund])).toEqual([["2", "Keine Positionen"]]);
    const mit = aufteilen(entwuerfe, pruefung, true);
    // Der geprüfte Stand geht mit, sonst lehnte der Server jeden Entwurf ab
    expect(mit.waehlbar.map((e) => [e.id, e.version])).toEqual([["1", "v"]]);
    expect(mit.ausgeschlossen.map((e) => [e.id, e.grund])).toEqual([
      ["2", "Keine Positionen"],
      ["3", "Der Kunde hat keine E-Mail-Adresse."],
    ]);
  });

  it("was nicht geprüft ist, etwa nach dem Anhalten, ist nicht wählbar", () => {
    const { waehlbar, ausgeschlossen } = aufteilen(entwuerfe, pruefung.slice(0, 1), false);
    expect(waehlbar.map((e) => e.id)).toEqual(["1"]);
    expect(ausgeschlossen.map((e) => e.grund)).toEqual(["Noch nicht geprüft.", "Noch nicht geprüft."]);
  });

  it("zählt Beträge und Zahlungsarten zusammen", () => {
    expect(zusammen([entwurf("1"), entwurf("2"), entwurf("3", { zahlungsart: "lastschrift", net: 100, tax: 19, gross: 119 })])).toEqual({
      anzahl: 3,
      net: 20_100,
      tax: 3_819,
      gross: 23_919,
      zahlungsarten: "2\u00a0×\u00a0Überweisung, 1\u00a0×\u00a0SEPA-Lastschrift",
    });
  });

  it("nennt, was festgeschrieben, gesendet und gescheitert ist", () => {
    const fertig = (versand: object | null) => ({ id: "x", nummer: "2026-1", fehler: null, versand }) as never;
    const offen = { id: "y", nummer: null, fehler: "Grund", versand: null };
    expect(ergebnisText([fertig(null)])).toBe("Eine Rechnung festgeschrieben.");
    expect(
      ergebnisText([fertig({ status: "gesendet" }), fertig({ status: "schon_gesendet" }), fertig({ status: "fehlgeschlagen", fehler: "voll" }), offen]),
    ).toBe("3 Rechnungen festgeschrieben. 2 per E-Mail gesendet, 1 E-Mail gescheitert. 1 Rechnung nicht freigegeben.");
    expect(ergebnisText([offen, offen])).toBe("Keine Rechnung festgeschrieben. 2 Rechnungen nicht freigegeben.");
  });

  it("zählt eine anderswo festgeschriebene Rechnung nicht als freigegeben", () => {
    expect(ergebnisText([{ id: "z", nummer: "2026-7", fehler: "Ist inzwischen schon festgeschrieben.", versand: null }])).toBe(
      "Keine Rechnung festgeschrieben. 1 Rechnung nicht freigegeben.",
    );
  });

  it("behauptet nach einem Abbruch nicht, dass nichts passiert ist", () => {
    expect(abschlussText("Keine Rechnung festgeschrieben.", { fehler: "Keine Verbindung.", vollstaendig: false })).toBe(
      "Abgebrochen: Keine Verbindung. Bestätigt ist bis dahin: Keine Rechnung festgeschrieben. Die zuletzt geschickten Rechnungen können trotzdem fertig sein.",
    );
    expect(abschlussText("5 Rechnungen festgeschrieben.", { fehler: null, vollstaendig: false })).toBe("5 Rechnungen festgeschrieben. Angehalten.");
    expect(abschlussText("5 Rechnungen festgeschrieben.", { fehler: null, vollstaendig: true })).toBe("5 Rechnungen festgeschrieben.");
  });

  it("nennt nach dem Prüfen, wie viele bereit sind", () => {
    expect(pruefText(aufteilen(entwuerfe, pruefung, true))).toBe("1 Entwurf bereit, 2 nicht dabei.");
    expect(pruefText(aufteilen(entwuerfe, pruefung, false))).toBe("2 Entwürfe bereit, 1 nicht dabei.");
    expect(pruefText({ waehlbar: [], ausgeschlossen: [] })).toBe("Kein Entwurf bereit.");
  });

  it("trennt gescheiterte E-Mails von nie versuchten, auch wenn der Grund nur aus diesem Durchgang bekannt ist", () => {
    const rechnung = (id: string, fehler: string | null) => ({ id, kunde: `Kunde ${id}`, nummer: `2026-${id}`, fehler });
    const { gescheitert, nieGesendet } = ohneMailGruppen(
      [rechnung("1", "Postfach voll"), rechnung("2", null), rechnung("3", null)],
      new Map([["3", "Der Kunde hat keine E-Mail-Adresse."]]),
    );
    expect(gescheitert.map((r) => [r.id, r.fehler])).toEqual([
      ["1", "Postfach voll"],
      ["3", "Der Kunde hat keine E-Mail-Adresse."],
    ]);
    expect(nieGesendet.map((r) => r.id)).toEqual(["2"]);
  });

  it("zeigt den Weg zur Freigabe: ab zwei Entwürfen als Hinweis, sonst als Link, solange es Rechnungen aus einem Fremdsystem gibt", () => {
    const zeile = (status: string, externalSource: string | null, kind = "rechnung") => ({ kind, status, externalSource });
    expect(freigabeWeg([zeile("draft", "abo"), zeile("draft", "abo")])).toBe(2);
    expect(freigabeWeg([zeile("draft", "abo"), zeile("draft", null)])).toBe("link");
    // Nach dem Lauf bleibt der Weg zu den gescheiterten E-Mails
    expect(freigabeWeg([zeile("final", "abo")])).toBe("link");
    expect(freigabeWeg([zeile("final", "fremdsystem"), zeile("draft", null), zeile("final", "abo", "storno")])).toBeNull();
  });

  it("benennt den Lauf mit Quelle, Datum und offenen Entwürfen", () => {
    expect(laufName({ quelle: "abo", datum: "2026-09-01", entwuerfe: 312, fehlgeschlagen: 0 })).toBe("abo · 01.09.2026 · 312 Entwürfe");
    expect(laufName({ quelle: "abo", datum: "2026-09-01", entwuerfe: 0, fehlgeschlagen: 1 })).toBe("abo · 01.09.2026 · 1 E-Mail gescheitert");
  });
});
