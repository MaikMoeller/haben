import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NewTabLink } from "./NewTabLink.tsx";

/** Der Link als HTML; den Text gibt createElement als Kind mit, nicht als Eigenschaft */
function html(props: Omit<ComponentProps<typeof NewTabLink>, "children">, text: string): string {
  return renderToStaticMarkup(createElement(NewTabLink, props as ComponentProps<typeof NewTabLink>, text));
}

describe("NewTabLink: Link in einen neuen Tab (DESIGN.md, Barrierefreiheit)", () => {
  it("öffnet in neuem Tab ohne Zugriff auf Haben und nennt das dem Screenreader", () => {
    expect(html({ href: "https://haben.app/", className: "btn" }, "Anleitung")).toBe(
      '<a href="https://haben.app/" class="btn" target="_blank" rel="noopener noreferrer">Anleitung<span class="visually-hidden"> (öffnet in neuem Tab)</span></a>',
    );
  });

  it("hängt den Zusatz an einen eigenen Namen, der den Inhalt verdeckt", () => {
    expect(html({ href: "/api/x", "aria-label": "PDF der Abfrage vom 01.12.2026" }, "PDF")).toContain(
      'aria-label="PDF der Abfrage vom 01.12.2026 (öffnet in neuem Tab)"',
    );
  });
});
