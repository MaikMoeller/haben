import { describe, expect, it } from "vitest";
import type { Betreiber } from "./betreiber.ts";
import { ericHinweis } from "./eric-hinweis.ts";

const keine = { name: null, supportUrl: null, impressumUrl: null, datenschutzUrl: null } satisfies Betreiber;

describe("ericHinweis", () => {
  it("nennt mit ERIC_HOME und Betreiber-Namen den Betreiber, mit Support-Link", () => {
    const hinweis = ericHinweis("env", { ...keine, name: "Muster Hosting", supportUrl: "https://muster-hosting.example/support" });
    expect(hinweis).toEqual({
      art: "betreiber",
      text: "ERiC stellt Muster Hosting bereit und hält es aktuell.",
      supportUrl: "https://muster-hosting.example/support",
    });
  });

  it("nennt den Betreiber ohne Link, wenn keine Support-Adresse gesetzt ist", () => {
    const hinweis = ericHinweis("env", { ...keine, name: "Muster Hosting" });
    expect(hinweis).toEqual({ art: "betreiber", text: "ERiC stellt Muster Hosting bereit und hält es aktuell.", supportUrl: null });
  });

  it("nennt im Betreiber-Fall weder die Variable noch einen Pfad", () => {
    const hinweis = ericHinweis("env", { ...keine, name: "Muster Hosting", supportUrl: "https://muster-hosting.example/support" });
    expect(hinweis?.text).not.toMatch(/ERIC_HOME|\//);
  });

  it("lässt ohne Betreiber den Text für Selbst-Hoster wie bisher", () => {
    const erwartet = {
      art: "selbst",
      text: "ERiC ist über ERIC_HOME eingebunden. Zum Aktualisieren das Paket dort austauschen oder ERIC_HOME entfernen und hier herunterladen.",
    };
    expect(ericHinweis("env", null)).toEqual(erwartet);
    expect(ericHinweis("env", keine)).toEqual(erwartet);
  });

  it("bleibt bei nur gesetzter Support-Adresse ohne Namen beim bisherigen Text", () => {
    expect(ericHinweis("env", { ...keine, supportUrl: "https://muster-hosting.example/support" })?.art).toBe("selbst");
  });

  it("lässt eine Support-Adresse ohne https:// weg", () => {
    expect(ericHinweis("env", { ...keine, name: "X", supportUrl: "javascript:alert(1)" })).toMatchObject({ art: "betreiber", supportUrl: null });
  });

  it("gibt für heruntergeladenes oder fehlendes ERiC keinen Hinweis", () => {
    expect(ericHinweis("download", { ...keine, name: "Muster Hosting" })).toBeNull();
    expect(ericHinweis(null, null)).toBeNull();
  });
});
