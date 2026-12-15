import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
}));
import type { Data, DirectChoice } from "./-bank-daten.ts";
import { BuchungsartWahl } from "./-bank-zuordnung-wahl.tsx";

const directKinds = [
  { value: "ustVorauszahlung", label: "Umsatzsteuer-Voranmeldung (Zahlung oder Erstattung)" },
  { value: "gebuehren", label: "Kontoführung und Bankgebühren" },
] as Data["directKinds"];

const wahl = (value: DirectChoice, ausgabe = true) =>
  renderToStaticMarkup(createElement(BuchungsartWahl, { directKinds, gesellschaft: false, ueberzahlung: false, ausgabe, value, onChange: () => {} }));

describe("„Buchen als“: Hinweis zur Umsatzsteuer-Voranmeldung (#3029)", () => {
  it.each([true, false])("bei der Umsatzsteuer-Voranmeldung (Ausgabe: %s) grenzt er Voranmeldung und Steuerzahlung ab", (ausgabe) => {
    const html = wahl("ustVorauszahlung", ausgabe);
    expect(html).toContain("Eine abgegebene Voranmeldung ordnest du als offenen Posten zu.");
    expect(html).toContain("auch eine Erstattung, buchst du als „Steuerzahlung oder Erstattung (Finanzamt, Gemeinde)“.");
  });

  it("bei anderen Arten steht er nicht da", () => {
    expect(wahl("gebuehren")).not.toContain("abgegebene Voranmeldung");
    expect(wahl("steuer")).not.toContain("abgegebene Voranmeldung");
  });

  it("die Auswahl nennt die Option mit Zahlung und Erstattung", () => {
    expect(wahl("ustVorauszahlung")).toContain("Umsatzsteuer-Voranmeldung (Zahlung oder Erstattung)</option>");
  });
});
