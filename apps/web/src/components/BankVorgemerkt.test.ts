import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VorgemerkteUmsaetze } from "./BankVorgemerkt.tsx";

const umsatz = {
  id: "11111111-1111-4111-8111-111111111111",
  bankAccountId: "a",
  bookingDate: "2026-10-19",
  amount: -4999,
  counterpartyName: "Telefon Beispiel GmbH",
  purpose: "Mobilfunk",
  stand: "2026-10-18T06:00:00.000Z",
};
const zeilen = (umsaetze: Parameters<typeof VorgemerkteUmsaetze>[0]["umsaetze"], kontoName: ReadonlyMap<string, string> | null = null) =>
  renderToStaticMarkup(createElement(VorgemerkteUmsaetze, { umsaetze, kontoName }));
/** Sichtbarer Text ohne Elemente */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("VorgemerkteUmsaetze (#1394)", () => {
  it("nennt Tag, Gegenseite, Zweck, Betrag, das Wort „Vorgemerkt“ und den Stand des Abrufs", () => {
    const html = zeilen([umsatz]);
    for (const teil of ["19.10.2026", "Telefon Beispiel GmbH", "Mobilfunk", "49,99", "Vorgemerkt", "Stand 18.10."]) expect(text(html)).toContain(teil);
  });

  it("kennzeichnet einen Stand von heute, den das Handy weglässt, einen älteren nicht", () => {
    expect(zeilen([{ ...umsatz, stand: new Date().toISOString() }])).toContain("tx-stand-heute");
    expect(zeilen([umsatz])).not.toContain("tx-stand-heute");
  });

  it("lässt sich weder auswählen noch bestätigen", () => {
    expect(zeilen([umsatz])).not.toMatch(/<(a|button|input)\b|tabindex/);
  });

  it("zeigt ohne Tag und Gegenseite einen Strich und in „Alle Konten“ den Namen des Kontos", () => {
    const html = text(zeilen([{ ...umsatz, bookingDate: null, counterpartyName: "" }], new Map([["a", "Geschäftskonto"]])));
    expect(html).toContain("– –");
    expect(html).toContain("Geschäftskonto · Mobilfunk");
  });
});
