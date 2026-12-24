import { describe, expect, it } from "vitest";
import { standardAus, standardFuerProfil, texteImProfil, texteNachProfilwechsel } from "./standard-texte.ts";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const alle = { kind: "kopf" as const, text: "Für alle", letterheadProfileId: null, standardFuer: "rechnung" };
const fuss = { kind: "fuss" as const, text: "Danke", letterheadProfileId: null, standardFuer: "rechnung" };
const studio = { kind: "kopf" as const, text: "Vom Studio", letterheadProfileId: STUDIO, standardFuer: "rechnung" };
const angebot = { kind: "kopf" as const, text: "Unser Angebot", letterheadProfileId: STUDIO, standardFuer: "angebot" };
const lose = { kind: "kopf" as const, text: "Nur zum Einfügen", letterheadProfileId: null, standardFuer: null };

describe("Standard-Textbaustein je Markenprofil (#245)", () => {
  it("der eigene des Profils geht dem für alle vor, Kopf- und Fußtext einzeln", () => {
    expect(standardAus([])).toEqual({ kopf: "", fuss: "" });
    expect(standardAus([alle, fuss, studio])).toEqual({ kopf: "Vom Studio", fuss: "Danke" });
    const bausteine = [lose, angebot, alle, fuss, studio];
    expect(standardFuerProfil(bausteine, "rechnung", STUDIO)).toEqual({ kopf: "Vom Studio", fuss: "Danke" });
    expect(standardFuerProfil(bausteine, "rechnung", null)).toEqual({ kopf: "Für alle", fuss: "Danke" });
    expect(standardFuerProfil(bausteine, "angebot", null)).toEqual({ kopf: "", fuss: "" });
  });

  it("Wechsel des Profils: unveränderte Texte gehen mit, selbst geschriebene bleiben", () => {
    const bisher = { kopf: "Für alle", fuss: "" };
    const neu = { kopf: "Vom Studio", fuss: "Danke vom Studio" };
    expect(texteNachProfilwechsel({ intro: "Für alle\n", note: "" }, bisher, neu)).toEqual({ intro: "Vom Studio", note: "Danke vom Studio" });
    expect(texteNachProfilwechsel({ intro: "Selbst geschrieben", note: "Bitte beachten" }, bisher, neu)).toEqual({
      intro: "Selbst geschrieben",
      note: "Bitte beachten",
    });
    // Zurück zum ersten Profil steht wieder der erste Standard da
    expect(texteNachProfilwechsel({ intro: "Vom Studio", note: "Danke vom Studio" }, neu, bisher)).toEqual({ intro: "Für alle", note: "" });
  });

  it("Entwurf für einen Kunden: Texte seines Profils statt des Standardprofils, leer und null sind das Standardprofil", () => {
    const FIRMA = "22222222-2222-4222-8222-222222222222";
    const KANZLEI = "33333333-3333-4333-8333-333333333333";
    const kontext = {
      markenprofile: [
        { id: FIRMA, isDefault: true },
        { id: STUDIO, isDefault: false },
      ],
      textBlocks: [alle, fuss, studio, { ...studio, text: "Von der Beratung", letterheadProfileId: FIRMA }],
    };
    const leer = { intro: "Von der Beratung", note: "Danke" };
    const imStudio = { intro: "Vom Studio", note: "Danke" };
    expect(texteImProfil(leer, kontext, "rechnung", null, STUDIO)).toEqual(imStudio);
    expect(texteImProfil(imStudio, kontext, "rechnung", STUDIO, "")).toEqual(leer);
    expect(texteImProfil(leer, kontext, "rechnung", null, null)).toEqual(leer);
    // Der Kopftext der Firma im Profil Studio ist nicht dessen Standard: Er gilt als selbst geschrieben und bleibt; deshalb wird gleich
    // beim Vorbelegen gewechselt
    const kanzlei = { ...studio, text: "Von der Kanzlei", letterheadProfileId: KANZLEI };
    expect(texteImProfil(leer, { ...kontext, textBlocks: [...kontext.textBlocks, kanzlei] }, "rechnung", STUDIO, KANZLEI)).toEqual(leer);
  });
});
