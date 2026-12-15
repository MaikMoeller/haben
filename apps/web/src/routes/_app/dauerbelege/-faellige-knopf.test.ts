import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FaelligeJetztAnlegen } from "./-faellige-knopf.tsx";

const nichts = () => {};
const markup = (anzahl: number) => renderToStaticMarkup(createElement(FaelligeJetztAnlegen, { anzahl, busy: false, onRun: nichts }));

describe("Knopf „fällige jetzt anlegen“", () => {
  it("nennt bei fünf fälligen Terminen 5 fällige Belege", () => {
    expect(markup(5)).toBe('<button type="button" class="btn">5 fällige Belege jetzt anlegen</button>');
  });

  it("ein einzelner Beleg steht in der Einzahl", () => {
    expect(markup(1)).toBe('<button type="button" class="btn">1 fälligen Beleg jetzt anlegen</button>');
  });

  it("nichts fällig: kein Knopf", () => {
    expect(markup(0)).toBe("");
  });
});
