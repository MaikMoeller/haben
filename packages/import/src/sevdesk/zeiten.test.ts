import { describe, expect, it } from "vitest";
import type { SevTextTemplate } from "./types-zusatzdaten.ts";
import { mapSevDocumentText, mapSevTextTemplate } from "./zeiten.ts";

const template = (over: Partial<SevTextTemplate>): SevTextTemplate => ({
  id: "5102",
  objectName: "TextTemplate",
  name: " Rechnung Standard ",
  text: "<p>Guten Tag,</p><p>wir berechnen:</p>",
  objectType: "RE",
  textType: "HEAD",
  category: "DOCUMENT",
  main: "1",
  ...over,
});

// #3775: Kopf- und Fußtexte aus /TextTemplate als Vorschlag für Textbausteine
describe("Kopf- und Fußtexte aus sevDesk", () => {
  it("nimmt Bezeichnung, Art, Text ohne HTML, Belegart und Vorgabe", () => {
    expect(mapSevDocumentText(template({}))).toEqual({
      externalId: "5102",
      name: "Rechnung Standard",
      kind: "kopf",
      text: "Guten Tag,\nwir berechnen:",
      objectType: "Rechnung",
      main: true,
      placeholders: [],
    });
    expect(mapSevDocumentText(template({ textType: "FOOT", objectType: "ALL", main: "0" }))).toMatchObject({ kind: "fuss", objectType: "alle", main: false });
  });

  it("lässt Vorlagen für E-Mails, Signaturen und unbekannte Arten draußen", () => {
    const outside: Partial<SevTextTemplate>[] = [
      { category: "MAIL", textType: "TEXT" },
      { category: "MAIL", textType: "HEAD" },
      { category: "MAIL", textType: "SIGNATURE" },
      { category: "DOCUMENT", textType: "SIGNATURE" },
      { category: "DOCUMENT", textType: "TEXT" },
      { category: "DOCUMENT", textType: null },
      { category: null, textType: "HEAD" },
    ];
    expect(outside.map((o) => mapSevDocumentText(template(o)))).toEqual(outside.map(() => null));
  });

  it("nennt eine unbekannte Belegart als solche", () => {
    expect(mapSevDocumentText(template({ objectType: "XY" }))?.objectType).toBe("unbekannte Belegart (XY)");
    expect(mapSevDocumentText(template({ objectType: null }))?.objectType).toBe("");
  });

  // Aus einer präparierten Sicherung käme sonst eine Funktion statt eines Texts, und die Umzugsseite ließe sich nicht mehr laden
  it("nimmt Namen aus Object.prototype nicht für bekannte Kürzel", () => {
    for (const key of ["constructor", "toString", "__proto__"]) {
      expect(mapSevDocumentText(template({ textType: key }))).toBeNull();
      expect(mapSevDocumentText(template({ objectType: key }))?.objectType).toBe(`unbekannte Belegart (${key})`);
      expect(mapSevTextTemplate(template({ objectType: key, textType: key, category: key }))).toMatchObject({ objectType: key, textType: key, category: key });
    }
  });

  it("lässt Platzhalter von sevDesk als Text stehen und nennt jeden einmal", () => {
    const text = "<p>Fragen an [%KONTAKTPERSON%], fällig am <b>[%ZAHLUNGSZIEL%]</b>.<br>Gruß, [%KONTAKTPERSON%]</p>";
    expect(mapSevDocumentText(template({ text }))).toMatchObject({
      text: "Fragen an [%KONTAKTPERSON%], fällig am [%ZAHLUNGSZIEL%].\nGruß, [%KONTAKTPERSON%]",
      placeholders: ["[%KONTAKTPERSON%]", "[%ZAHLUNGSZIEL%]"],
    });
  });
});
