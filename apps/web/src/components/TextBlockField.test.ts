import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BelegText } from "./BelegText.tsx";
import { insertBlockWithin } from "./TextBlockField.tsx";

/* Review #3189: Der Fußtext des Lieferscheins darf 5000 Zeichen haben, und ein Baustein darf das Feld nicht über die Grenze füllen */

it("nimmt die Höchstlänge des Belegs statt fest 2000", () => {
  const html = renderToStaticMarkup(
    createElement(BelegText, {
      art: "fuss",
      offen: true,
      onOeffnen: () => {},
      value: "",
      onChange: () => {},
      blocks: [],
      contactId: null,
      placeholders: [],
      maxLength: 5000,
    }),
  );
  expect(html).toContain('maxLength="5000"'.toLowerCase());
});

it("fügt einen Baustein nur ein, wenn der ganze Text danach noch passt", () => {
  expect(insertBlockWithin("Dank", "Rückgabe bis Freitag", 100)).toEqual({ text: "Dank\n\nRückgabe bis Freitag" });
  const voll = "x".repeat(90);
  expect(insertBlockWithin(voll, "Rückgabe bis Freitag", 100)).toEqual({
    refused: "Der Baustein passt nicht mehr, das Feld hat höchstens 100 Zeichen.",
  });
});
