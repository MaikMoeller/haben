import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Data } from "../../../components/jahreserklaerung/typen.ts";
import { SubmitPanel } from "./-jahr-senden.tsx";

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
  useRouter: () => ({ invalidate: async () => {} }),
}));
vi.mock("../../../lib/use-elster-auftrag.ts", () => ({ useElsterAuftrag: () => async () => undefined }));
vi.mock("../../../lib/heute.ts", () => ({ useHeute: () => "2026-11-13" }));
vi.mock("../../../server/functions/elster-klaerung.ts", () => ({ klaereElsterUebermittlung: {} }));
vi.mock("../../../server/functions/annual.ts", () => ({ getMeinElsterWerte: vi.fn(), submitAnnualReturn: vi.fn(), fileAnnualElsewhere: vi.fn() }));
// Das Menü zeichnet seine Punkte erst offen; hier zählt, welche die Seite anbietet
vi.mock("../../../components/MoreActionsMenu.tsx", () => ({
  MoreActionsMenu: ({ items }: { items: { key: string; label: string; href?: string; disabled?: boolean }[] }) =>
    items.map((item) => createElement("span", { key: item.key, "data-menu": item.disabled ? "gesperrt" : (item.href ?? "frei") }, item.label)),
}));

const ZERTIFIKAT = { filename: "haben.pfx", validUntil: null };
const OHNE_ERIC = { mode: "simuliert", herstellerIdConfigured: false, certificate: null };
const OHNE_ID = { mode: "eric", herstellerIdConfigured: false, certificate: ZERTIFIKAT };
const BEREIT = { mode: "eric", herstellerIdConfigured: true, certificate: ZERTIFIKAT };
const VERMERK = { id: "v", filedOn: "2026-05-04", transferTicket: "et9f3k2m7q1x", note: "Vom Steuerbüro", amount: 100, hasPdf: false };

const html = (
  setup: object,
  { form = "ust", sperrgrund = null, ...rest }: { form?: "ust" | "euer"; sperrgrund?: string | null; sent?: boolean; submitted?: object; data?: object } = {},
) =>
  renderToStaticMarkup(
    createElement(SubmitPanel, {
      form,
      sperrgrund,
      sent: rest.sent ?? false,
      submitted: (rest.submitted ?? null) as Data["ust"]["submitted"],
      data: {
        year: 2025,
        laufend: false,
        rechtsform: "einzelunternehmen",
        ust: { abschluss: 100, anzeige: { abschluss: 100 } },
        euer: { gewinn: 100, iabBerichtigung: false },
        unklar: { ust: null, euer: null, kst: null, gewst: null },
        ...setup,
        ...rest.data,
      } as unknown as Data,
    }),
  );

describe("SubmitPanel (#2114)", () => {
  it("ohne eigene Hersteller-ID ist Kopieren der Knopf, Senden und Vermerken stehen im Menü daneben", () => {
    const markup = html(OHNE_ERIC);
    expect(markup).toContain(">Für ELSTER kopieren</button>");
    expect(markup).toContain('<span data-menu="frei">Über ERiC senden</span>');
    expect(markup).toContain('<span data-menu="frei">Abgabe außerhalb von Haben vermerken</span>');
  });

  // ERiC lehnt dann schon das Prüfen ab: kein Dialog ohne Inhalt, sondern der Weg zur Hersteller-ID
  it("mit ERiC ohne Hersteller-ID führt das Menü zum Antrag statt in einen leeren Dialog", () => {
    const markup = html(OHNE_ID);
    expect(markup).not.toContain('data-menu="frei">Über ERiC senden');
    expect(markup).toMatch(/data-menu="https:[^"]*hersteller-id[^"]*">Hersteller-ID für ERiC beantragen/);
  });

  it("mit Hersteller-ID ist Senden der Weg, Vermerken der Knopf darunter", () => {
    const markup = html(BEREIT);
    expect(markup).not.toContain("Für ELSTER kopieren");
    expect(markup).toContain("Umsatzsteuererklärung übermitteln");
    expect(markup).toContain(">Abgabe vermerken</button>");
  });

  it("nennt am gesperrten Senden den Grund und verbindet ihn mit den Knöpfen", () => {
    const markup = html(BEREIT, { sperrgrund: "Gesperrt wegen 2 Warnungen." });
    const id = /<p id="([^"]+)"[^>]*>Gesperrt wegen 2 Warnungen\.<\/p>/.exec(markup)?.[1];
    expect(id).toBeDefined();
    expect(markup).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*aria-describedby="${id}"[^>]*>Nur prüfen`));
    expect(html(BEREIT, { data: { laufend: true } })).toContain("Senden geht erst nach Ablauf des Jahres.");
  });

  it("bietet nach dem Senden keinen Vermerk an, den der Server ablehnt", () => {
    expect(html(BEREIT, { sent: true })).not.toContain(">Abgabe vermerken</button>");
    expect(html(BEREIT, { sent: true })).toContain("Schon übermittelt.");
  });

  it("zeigt nach einem Vermerk nur noch ihn", () => {
    for (const setup of [OHNE_ERIC, OHNE_ID, BEREIT]) {
      const markup = html(setup, { submitted: VERMERK });
      expect(markup).toContain("Vom Steuerbüro");
      expect(markup).not.toContain("<button");
    }
  });

  // Sonst läge die Erklärung am Ende doppelt beim Finanzamt (#2941)
  it("bietet bis zur Klärung einer unklaren Übermittlung keinen zweiten Weg der Abgabe an, auch nicht Mein ELSTER", () => {
    const ust = { id: "u", titel: "Umsatzsteuererklärung 2025", am: new Date("2026-05-04T10:00:00Z") };
    for (const setup of [OHNE_ERIC, OHNE_ID, BEREIT]) {
      const markup = html(setup, { data: { unklar: { ust, euer: null } } });
      expect(markup).toContain("Übermittlung vom 04.05.2026, 12:00 Uhr unklar.");
      expect(markup).toContain(">Klären</button>");
      expect(markup).not.toContain("Für ELSTER kopieren");
      expect(markup).not.toContain(">Abgabe vermerken</button>");
      // Die andere Erklärung des Jahres ist nicht betroffen
      expect(html(setup, { form: "euer", data: { unklar: { ust, euer: null } } })).not.toContain("unklar");
    }
    const bereit = html(BEREIT, { data: { unklar: { ust, euer: null } } });
    expect(bereit).toContain("Echt senden geht erst, wenn die unklare Übermittlung geklärt ist.");
    expect(bereit).toContain(">Nur prüfen</button>");
  });

  // Die Anlage EÜR der GbR gehört zur Feststellungserklärung; Haben sendet sie nicht und füllt sie nicht vor (#639)
  it("lässt die Anlage EÜR der GbR nur vermerken", () => {
    const markup = html(OHNE_ERIC, { form: "euer", data: { rechtsform: "gbr" } });
    expect(markup).toContain(">Abgabe vermerken</button>");
    expect(markup).not.toContain("Für ELSTER kopieren");
    expect(markup).not.toContain("ERiC");
  });
});
