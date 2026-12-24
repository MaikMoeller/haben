import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AttachmentNames } from "./AttachmentNames.tsx";

const html = (names: string[]) => renderToStaticMarkup(createElement(AttachmentNames, { names }));

describe("Dateinamen der Anhänge im Versandformular und im Mail-Protokoll (#2535)", () => {
  it("nennt einen einzelnen Anhang in einer Zeile, ohne Liste", () => {
    expect(html(["Rechnung-1-Muster-GmbH.pdf"])).toContain("Anhang: Rechnung-1-Muster-GmbH.pdf");
    expect(html(["Rechnung-1-Muster-GmbH.pdf"])).not.toContain("<ul");
  });

  it("zeigt mehrere als benannte Liste, je Name ein Eintrag, auch mit Komma im Namen", () => {
    const markup = html(["Rechnung-1-Müller,-Meier-&-Partner.pdf", "Rechnung-1-cii-Müller,-Meier-&-Partner.xml"]);
    expect(markup.match(/<li>(.*?)<\/li>/g)).toEqual([
      "<li>Rechnung-1-Müller,-Meier-&amp;-Partner.pdf</li>",
      "<li>Rechnung-1-cii-Müller,-Meier-&amp;-Partner.xml</li>",
    ]);
    const label = markup.match(/<ul[^>]* aria-labelledby="([^"]+)"/)![1];
    expect(markup).toContain(`<span id="${label}">Anhänge:</span>`);
  });

  it("zeigt ohne Anhang nichts", () => {
    expect(html([])).toBe("");
  });
});
