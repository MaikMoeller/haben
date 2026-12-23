import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Icon } from "../../../components/Icon.tsx";
import { AusleseHinweis } from "./-beleg-auslese-hinweis.tsx";

const NICHT_BEREIT = "KI-Dienst gerade nicht bereit. Bitte später erneut auslesen.";

const html = (props: Partial<Parameters<typeof AusleseHinweis>[0]>) =>
  renderToStaticMarkup(createElement(AusleseHinweis, { text: NICHT_BEREIT, status: "fehler", naechsterVersuch: null, ...props }));

describe("Hinweis zur Auslesung am Beleg", () => {
  it("nicht bereit: ein Hinweis, kein Fehler (#3219)", () => {
    const markup = html({});
    expect(markup).toContain(NICHT_BEREIT);
    expect(markup).toContain('class="banner banner-info"');
    expect(markup).toContain(renderToStaticMarkup(createElement(Icon, { name: "info" })));
  });

  it("jeder andere Fehlschlag bleibt ein Fehler", () => {
    expect(html({ text: "Fehler des KI-Dienstes (HTTP 500)." })).toContain('class="banner banner-danger"');
  });

  it("eine Warnung nach gelungener Auslesung bleibt eine Warnung", () => {
    expect(html({ text: "Die Summen passen nicht zusammen.", status: "fertig" })).toContain('class="banner"');
  });

  it("nennt den nächsten Versuch auch hinter einem anderen vorübergehenden Fehler", () => {
    const markup = html({ text: "Fehler des KI-Dienstes (HTTP 500).", naechsterVersuch: { attempt: 2, of: 3, at: new Date() } });
    expect(markup).toContain("Fehler des KI-Dienstes (HTTP 500). Haben liest den Beleg");
  });

  it("nennt den nächsten Versuch hinter der Meldung (#3627), ohne zum Auslesen von Hand aufzufordern", () => {
    const markup = html({ naechsterVersuch: { attempt: 2, of: 3, at: new Date() } });
    expect(markup).toMatch(/>KI-Dienst gerade nicht bereit\. Haben liest den Beleg um \d\d:\d\d Uhr erneut aus \(Versuch 2 von 3\)\./);
  });
});
