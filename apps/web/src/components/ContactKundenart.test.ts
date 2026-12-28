import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { kontaktEingaben } from "./contact-form-eingaben.ts";
import { ContactKundenart } from "./ContactKundenart.tsx";
import { InvoiceCustomerFields } from "./InvoiceEditorFields.tsx";
import type { InvoiceEditorModel } from "./use-invoice-editor.ts";

/* Kundenart (#781): Feld am Kontakt, Anzeige unter „Kunde“ im Angebot. Alle Daten sind erfunden. */

// Die Kundenauswahl braucht den Router; hier geht es um den Hinweis darunter
vi.mock("./ContactCombobox.tsx", () => ({ ContactCombobox: () => null }));

const eingaben = (felder: Record<string, string>) => {
  const form = new FormData();
  for (const [name, wert] of Object.entries({ name: "Rheinpixel GmbH", isCustomer: "on", ...felder })) form.set(name, wert);
  return kontaktEingaben(form, false, [], []);
};

describe("Kundenart am Kontakt (#781)", () => {
  it("steht als Text in der Auswahl und als Schlüssel im Formular", () => {
    const feld = (istKunde: boolean) => renderToStaticMarkup(createElement(ContactKundenart, { istKunde, initial: "ungeklaert", onGeaendert: () => {} }));
    const html = feld(true);
    expect(html).toContain("Ungeklärt");
    expect(html).toContain('<input type="hidden" name="kundenart" value="ungeklaert"/>');
    expect(feld(false)).toBe("");
  });

  it("geht mit dem Formular mit; ohne das Feld (nur Lieferant) bleibt sie unverändert", () => {
    expect(eingaben({ kundenart: "gmbh" })).toMatchObject({ kundenart: "gmbh" });
    expect(eingaben({})).not.toHaveProperty("kundenart");
  });
});

describe("Kundenart im Entwurf (#781)", () => {
  const kundenfelder = (mehr: object) =>
    renderToStaticMarkup(
      createElement(InvoiceCustomerFields, {
        editor: {
          kind: "angebot",
          editable: true,
          error: () => undefined,
          contactChoices: [],
          contactPersons: [],
          customerQuotes: [],
          markenprofile: [],
          touch: () => () => {},
          contact: null,
          ...mehr,
        } as unknown as InvoiceEditorModel,
        territoryDescription: undefined,
      }),
    );

  it("nennt im Angebot die Kundenart des gewählten Kunden, auch „Ungeklärt“, ohne eigenes Feld", () => {
    const html = kundenfelder({ contact: { id: "k1", name: "Rheinpixel GmbH", kundenart: "gmbh" } });
    expect(html).toContain("Kundenart laut Kontakt: GmbH.");
    expect(html).not.toContain('name="kundenart"');
    expect(kundenfelder({ contact: { id: "k2", name: "Neu", kundenart: "ungeklaert" } })).toContain("Kundenart laut Kontakt: Ungeklärt.");
  });

  it("steht ohne Kunden und in der Rechnung nicht da", () => {
    expect(kundenfelder({})).not.toContain("Kundenart");
    const rheinpixel = { id: "k1", name: "Rheinpixel GmbH", strasse: "Rheinufer 1", plz: "50667", ort: "Köln", kundenart: "gmbh" };
    expect(kundenfelder({ kind: "rechnung", contact: rheinpixel })).not.toContain("Kundenart");
  });
});
