import { describe, expect, it } from "vitest";
import { AUSBLENDBAR, antwortNachAusblendung, ausblendungLesen, ausblendungNachAntworten, BEREICHE, BEREICHE_IM_SCHRITT, FUNKTIONEN } from "./bereiche.ts";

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

describe("ELSTER-Hinweise (#3248)", () => {
  it("„Meldungen gibt die Steuerberatung ab“ blendet die Funktion elsterhinweise aus, „selbst“ zeigt sie wieder", () => {
    expect(ausblendungNachAntworten(["/kasse"], { elsterhinweise: false })).toEqual(["/kasse", "elsterhinweise"]);
    expect(ausblendungNachAntworten(["/kasse", "elsterhinweise"], { elsterhinweise: true })).toEqual(["/kasse"]);
    expect(ausblendungLesen(["elsterhinweise"])).toEqual(["elsterhinweise"]);
  });

  it("fragt im Schritt der Bereiche nicht ein zweites Mal, die Frage steht bei der Steuerberatung", () => {
    expect(BEREICHE_IM_SCHRITT.map((b) => b.id)).not.toContain("elsterhinweise");
    expect(BEREICHE_IM_SCHRITT.map((b) => b.id)).toContain("kasse");
  });
});

describe("Texte der Bereiche", () => {
  it("nennen keine Issuenummer, sie stehen unter Einstellungen › Bereiche und in der Einrichtung", () => {
    for (const text of [...FUNKTIONEN, ...BEREICHE].flatMap((b) => [b.wirkung, "label" in b ? b.label : b.frage])) expect(text).not.toMatch(/#\d/);
  });
});
