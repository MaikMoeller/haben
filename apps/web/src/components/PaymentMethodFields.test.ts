import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PaymentMethodField, PaymentMethodFields } from "./PaymentMethodFields.tsx";

/* Hinweise zur Zahlungsart, die nach der Wahl erscheinen, stehen vorher leer als Live-Region da (#3156) */

const felder = (overrides: Partial<ComponentProps<typeof PaymentMethodFields>> = {}) =>
  renderToStaticMarkup(
    createElement(PaymentMethodFields, {
      id: "zahlung",
      method: "ueberweisung",
      mandateId: "",
      mandates: [],
      contactId: "",
      paidVia: "",
      paidOn: "",
      paidViaError: null,
      paidOnError: null,
      onPaidVia: () => {},
      onPaidOn: () => {},
      onChange: () => {},
      ...overrides,
    }),
  );

const feld = (overrides: Partial<ComponentProps<typeof PaymentMethodField>> = {}) =>
  renderToStaticMarkup(createElement(PaymentMethodField, { value: "ueberweisung", onChange: () => {}, ...overrides }));

describe("Hinweis zur Lastschrift im Rechnungseditor (PaymentMethodFields)", () => {
  it("steht bei Überweisung leer bereit, ohne dass die Zahlungsart auf ihn verweist", () => {
    const html = felder();
    expect(html).toMatch(/<div id="zahlung-hint" class="field-hint" aria-live="polite"[^>]*><\/div>/);
    expect(html).not.toContain('aria-describedby="zahlung-hint"');
  });

  it("füllt bei der Lastschrift denselben Platz, und Zahlungsart und Mandat verweisen darauf", () => {
    const html = felder({ method: "lastschrift" });
    expect(html).toMatch(/<div id="zahlung-hint" class="field-hint" aria-live="polite"[^>]*>Erst den Kunden wählen\.<\/div>/);
    expect(html.match(/aria-describedby="zahlung-hint"/g)).toHaveLength(2);
  });
});

describe("Zahlungsart (PaymentMethodField)", () => {
  it("hält ohne announceHint keinen leeren Platz bereit: Im Rechnungseditor steht der Hinweis daneben", () => {
    expect(feld()).not.toContain("field-hint");
  });

  it("hält mit announceHint den Platz für den Hinweis der Vorlage leer bereit", () => {
    expect(feld({ announceHint: true })).toMatch(/<span id="[^"]*-hint" class="field-hint" aria-live="polite"><\/span>/);
  });
});
