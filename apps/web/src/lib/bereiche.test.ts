import { describe, expect, it } from "vitest";
import {
  AUSBLENDBAR,
  antwortNachAusblendung,
  ausblendungLesen,
  ausblendungNachAntworten,
  BEREICH_GRUPPEN,
  BEREICH_SCHRITTE,
  BEREICHE,
  bereichGefragt,
  MENUEPUNKT_WIRKUNG,
  NUR_IN_EINSTELLUNGEN,
  nurGefragteAntworten,
} from "./bereiche.ts";

describe("ausblendungLesen", () => {
  it("übersetzt die Fragen alter Stände in ihre Menüpunkte", () => {
    expect(ausblendungLesen(["personal", "angebote", "anlagen", "zeiteintraege", "mahnwesen"])).toEqual([
      "/angebote",
      "/anlagen",
      "/auftragsbestaetigungen",
      "/darlehen",
      "/leistungen",
      "/lieferscheine",
      "/lohn",
      "/sv-meldeportal",
      "mahnwesen",
    ]);
  });

  it("nimmt Menüpunkte und Funktionen, wie sie sind, ohne Doppelte, und lässt Unbekanntes und Festes weg", () => {
    expect(ausblendungLesen(["/kasse", "kasse", "/rechnungen", "/gibt-es-nicht", 42, "rechnungserstellung"])).toEqual(["/kasse", "rechnungserstellung"]);
  });

  it("lässt jeden ausblendbaren Wert stehen", () => {
    expect(ausblendungLesen(AUSBLENDBAR)).toEqual([...AUSBLENDBAR].sort());
  });
});

describe("antwortNachAusblendung", () => {
  it("„nein“ nur, wenn alle Menüpunkte der Frage ausgeblendet sind, offen bei einem Teil", () => {
    expect(antwortNachAusblendung("anlagen", ["/anlagen", "/darlehen"])).toBe(false);
    expect(antwortNachAusblendung("anlagen", ["/darlehen"])).toBeUndefined();
    expect(antwortNachAusblendung("anlagen", ["/kasse"])).toBe(true);
  });
});

describe("ausblendungNachAntworten", () => {
  it("„nein“ blendet alle Menüpunkte der Frage aus, „ja“ zeigt sie, ohne Antwort bleibt die Auswahl einzelner Punkte", () => {
    const vorher = ["/darlehen", "/kasse", "/ueberweisungen"];
    expect(ausblendungNachAntworten(vorher, { personal: false, kasse: true })).toEqual(["/darlehen", "/lohn", "/sv-meldeportal", "/ueberweisungen"]);
  });

  it("übersetzt dabei alte Stände", () => {
    expect(ausblendungNachAntworten(["angebote"], { kasse: false })).toEqual(["/angebote", "/auftragsbestaetigungen", "/kasse", "/lieferscheine"]);
  });
});

describe("Fragen der Einrichtung und Einstellungen › Bereiche", () => {
  const gefragt: string[] = BEREICHE.flatMap((b) => [...b.ausblenden]);

  it("jeder ausblendbare Menüpunkt hat eine Frage oder steht bewusst nur in den Einstellungen", () => {
    const offen = AUSBLENDBAR.filter((s) => !gefragt.includes(s) && !(NUR_IN_EINSTELLUNGEN as readonly string[]).includes(s));
    expect(offen).toEqual([]);
  });

  it("fragt keinen Menüpunkt doppelt und nennt in den Ausnahmen nur ausblendbare, die keine Frage haben", () => {
    expect(new Set(gefragt).size).toBe(gefragt.length);
    for (const s of NUR_IN_EINSTELLUNGEN) {
      expect(AUSBLENDBAR).toContain(s);
      expect(gefragt).not.toContain(s);
    }
  });

  it("fragt nach einem Bereich, wenn das Menü einen seiner Punkte bei der Rechtsform zeigt: Pauschalen auch beim e.K.", () => {
    const pauschalen = BEREICHE.find((b) => b.id === "pauschalen")!;
    for (const rechtsform of ["einzelunternehmen", "ek"] as const) expect(bereichGefragt(pauschalen, rechtsform), rechtsform).toBe(true);
    for (const rechtsform of ["gbr", "gmbh", "ug"] as const) expect(bereichGefragt(pauschalen, rechtsform), rechtsform).toBe(false);
    // Funktionen ohne Menüpunkt und Lohn (ohne Mitarbeiter da, dort entsteht der erste) gibt es immer
    for (const b of BEREICHE.filter((b) => b.id !== "pauschalen")) expect(bereichGefragt(b, "gmbh"), b.id).toBe(true);
  });

  it("verwirft Antworten auf Fragen, die gerade nicht gestellt sind", () => {
    expect(nurGefragteAntworten({ pauschalen: false, kasse: false }, "gmbh")).toEqual({ kasse: false });
    expect(nurGefragteAntworten({ pauschalen: false, kasse: false }, "ek")).toEqual({ pauschalen: false, kasse: false });
  });

  it("jeder Abschnitt steht in genau einem Schritt, in der Reihenfolge der Abschnitte", () => {
    expect(BEREICH_SCHRITTE.flatMap((schritt) => schritt.gruppen)).toEqual([...BEREICH_GRUPPEN]);
  });

  it("die Wirkung steht nur an ausblendbaren Menüpunkten", () => {
    for (const s of Object.keys(MENUEPUNKT_WIRKUNG)) expect(AUSBLENDBAR).toContain(s);
  });
});
