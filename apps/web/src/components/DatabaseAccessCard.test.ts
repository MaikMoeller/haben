import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DatabaseAccessCard } from "./DatabaseAccessCard.tsx";

type Access = Parameters<typeof DatabaseAccessCard>[0]["access"];

const render = (access: Access) => renderToStaticMarkup(createElement(DatabaseAccessCard, { access }));

describe("DatabaseAccessCard: Warnhinweis nur bei weitergehenden Rechten (#2116)", () => {
  it("getrennte Rollen: leiser Stand ohne Hinweis", () => {
    const html = render({ role: "haben_app", loginRole: "haben_app", restricted: true, problems: [] });
    expect(html).not.toContain("banner");
    expect(html).toContain('<p class="small muted" style="margin:0;">Appbetrieb mit eingeschränkten Rechten.');
  });

  it("weitergehende Rechte: Hinweis mit Symbol und der Anleitung als Knopf, darunter die Gründe", () => {
    const html = render({
      role: "haben",
      loginRole: "haben",
      restricted: false,
      problems: ["Die Anmeldung oder eine erreichbare Rolle hat administrative Datenbankrechte."],
    });
    expect(html).toMatch(/<div class="banner banner-aktion" role="status"><svg data-icon="alert"[^>]*>.*?<\/svg><span>Verbindung mit weitergehenden Rechten/);
    expect(html).toContain(
      '<a class="btn btn-sm" href="https://haben.app/installation-konfiguration.html#getrennte-datenbankrollen" target="_blank" rel="noopener noreferrer">Anleitung<span class="visually-hidden"> (öffnet in neuem Tab)</span></a>',
    );
    expect(html).toContain("<li>Die Anmeldung oder eine erreichbare Rolle hat administrative Datenbankrechte.</li>");
    expect(html).not.toContain("eingeschränkten Rechten");
  });
});
