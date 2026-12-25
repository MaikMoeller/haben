import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Nur die Karte und ihre lesenden Angaben: Auswahl, Bezahlung, Umsätze und Umsatzsteuer sind hier nicht Thema
vi.mock("../../../components/ContactCombobox.tsx", () => ({ ContactCombobox: () => null, savedAsChoice: () => null }));
vi.mock("../../../components/NewContactDialog.tsx", () => ({ NewContactDialog: () => null }));
vi.mock("../../../components/BelegUmsatzsteuer.tsx", () => ({ BelegUmsatzsteuer: () => null }));
vi.mock("./-beleg-bezahlung.tsx", () => ({ Bezahlung: () => null }));
vi.mock("./-beleg-umsaetze.tsx", () => ({ BelegUmsaetze: () => null }));

import { Belegdaten } from "./-beleg-belegdaten.tsx";

const zeichne = (referenzen: { buyerOrderReference: string; despatchAdviceReference: string }, gesperrt = false) =>
  renderToStaticMarkup(
    createElement(Belegdaten, {
      f: {
        fieldsDisabled: gesperrt,
        invoiceNumber: "PH-1",
        documentDate: "2026-12-08",
        dueDate: "",
        serviceFrom: "",
        serviceTo: "",
        running: false,
        error: () => undefined,
        touch: (fn: unknown) => fn,
      } as never,
      data: { document: { extractedBy: "zugferd" }, extractedAt: "2026-12-08T10:00:00.000Z", suppliers: [], referenzen } as never,
    }),
  );

describe("Belegdaten: Bestell- und Lieferscheinnummer der E-Rechnung (#3498)", () => {
  it.each([false, true])("stehen als Name und Wert da, nicht als Feld (gebucht: %s)", (gebucht) => {
    const html = zeichne({ buyerOrderReference: "4500012345", despatchAdviceReference: "LS-0815" }, gebucht);
    expect(html).toMatch(/<dt>Bestellnummer<\/dt><dd[^>]*>4500012345<\/dd>/);
    expect(html).toMatch(/<dt>Lieferscheinnummer<\/dt><dd[^>]*>LS-0815<\/dd>/);
    expect(html).not.toMatch(/<input[^>]*(4500012345|LS-0815)/);
  });

  it("nennt nur, was die E-Rechnung enthält; ohne beide fehlt die Liste ganz", () => {
    const nurLieferschein = zeichne({ buyerOrderReference: "", despatchAdviceReference: "LS-0815" });
    expect(nurLieferschein).toContain("Lieferscheinnummer");
    expect(nurLieferschein).not.toContain("Bestellnummer");
    const nurBestellung = zeichne({ buyerOrderReference: "4500012345", despatchAdviceReference: "" });
    expect(nurBestellung).toMatch(/<dt>Bestellnummer<\/dt><dd[^>]*>4500012345<\/dd>/);
    expect(nurBestellung).not.toContain("Lieferscheinnummer");
    const ohne = zeichne({ buyerOrderReference: "", despatchAdviceReference: "" });
    expect(ohne).toContain("Rechnungsnummer");
    expect(ohne).not.toContain("<dl");
  });

  it("zeigt HTML aus der Datei als Text", () => {
    const html = zeichne({ buyerOrderReference: "<img src=x onerror=alert(1)>", despatchAdviceReference: '"><script>' });
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toMatch(/<img|<script/);
  });

  it("zeigt mehrere Leerzeichen einer Nummer, damit die kopierte zum Filter der REST-API passt", () => {
    const html = zeichne({ buyerOrderReference: "PO  0012", despatchAdviceReference: "LS  1" });
    expect(html).toMatch(/<dd[^>]*white-space:pre-wrap[^>]*>PO {2}0012<\/dd>/);
    expect(html).toMatch(/<dd[^>]*white-space:pre-wrap[^>]*>LS {2}1<\/dd>/);
  });

  it("eine lange Nummer ohne Leerzeichen bricht um, und der Browser übersetzt sie nicht", () => {
    const lang = "9".repeat(100);
    const html = zeichne({ buyerOrderReference: lang, despatchAdviceReference: lang });
    const werte = [...html.matchAll(/<dd([^>]*)>9{100}<\/dd>/g)].map((treffer) => treffer[1]);
    expect(werte).toHaveLength(2);
    for (const angaben of werte) {
      expect(angaben).toContain('translate="no"');
      expect(angaben).toContain("overflow-wrap:anywhere");
    }
  });
});
