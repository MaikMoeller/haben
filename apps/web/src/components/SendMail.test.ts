import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KopieWahl } from "./SendMail.tsx";

const auswahl = (copyPossible: boolean) =>
  renderToStaticMarkup(
    createElement(KopieWahl, {
      ansprechpartnerEmail: "mara@nordwerk.example",
      ansprechpartnerCopy: true,
      onAnsprechpartnerCopy: () => {},
      copyPossible,
      copyToMe: true,
      onCopyToMe: () => {},
    }),
  );

describe("Kopien beim Versand per E-Mail", () => {
  it("bietet die Blindkopie nur mit einer Adresse dafür an (#2758)", () => {
    expect(auswahl(true)).toContain("Blindkopie an mich");
    expect(auswahl(false)).not.toContain("Blindkopie an mich");
    expect(auswahl(false)).toContain("Kopie an mara@nordwerk.example");
  });
});
