import { formatEuro } from "@haben/core";
import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AbschlussAfaStand } from "../../lib/offene-afa.ts";

const { dialoge, close } = vi.hoisted(() => ({
  dialoge: [] as { title: string; confirmLabel: string; facts?: unknown; onConfirm: () => void; children: ReactNode }[],
  close: vi.fn(async () => ({})),
}));
vi.mock("../../server/functions/abschluss.ts", () => ({ closeYearFn: close }));
vi.mock("../../server/functions/assets.ts", () => ({ bookDepreciationFn: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
  useRouter: () => ({ invalidate: async () => {} }),
}));
// Der echte Dialog steht erst im Browser im Dokument; hier zählt, was die Seite ihm gibt
vi.mock("../ConfirmDialog.tsx", () => ({
  ConfirmDialog: (props: (typeof dialoge)[number]) => {
    dialoge.push(props);
    return createElement(Fragment);
  },
}));
import { sperrendePunkte } from "../../lib/jahresabschluss.ts";
import { JahrAbschliessen } from "./JahrAbschliessen.tsx";
import { OffenePunkte } from "./OffenePunkte.tsx";

/*
 * Fehlende AfA mit dem Jahresabschluss buchen (#3545): Der Abschluss ist frei, wenn nur sie fehlt und er sie mitbuchen kann.
 * Die Rückfrage nennt Zahl und Summe, und nur das wird bestätigt. Sonst steht der Knopf „AfA … buchen“ bei den offenen Punkten.
 */

const AFA = { tone: "fehler" as const, text: "AfA 2025 fehlt für 2 Anlagen.", afa: true as const };
const BELEG = { tone: "fehler" as const, text: "Ein Beleg mit Datum in 2025 ist noch nicht gebucht." };
const LAUFEND = { tone: "fehler" as const, text: "Das Jahr 2025 ist noch nicht vorbei.", laufend: true as const };
const stand = (teil: Partial<AbschlussAfaStand> = {}): AbschlussAfaStand => ({
  jahr: 2025,
  anlagen: 2,
  summe: 720_000,
  restbuchwert: 0,
  fahrzeuge: [],
  buchbar: true,
  steuern: null,
  mitAbschluss: true,
  ...teil,
});

const text = (node: ReactNode) => renderToStaticMarkup(createElement(Fragment, null, node));
beforeEach(() => {
  dialoge.length = 0;
  close.mockClear();
});

describe("sperrendePunkte", () => {
  it("lässt fehlende AfA nur weg, wenn der Abschluss sie mitbucht", () => {
    expect(sperrendePunkte({ issues: [AFA], afaBuchen: stand() })).toEqual([]);
    expect(sperrendePunkte({ issues: [AFA, BELEG], afaBuchen: stand() })).toEqual([BELEG]);
    expect(sperrendePunkte({ issues: [AFA], afaBuchen: stand({ mitAbschluss: false }) })).toEqual([AFA]);
    expect(sperrendePunkte({ issues: [{ tone: "hinweis" }], afaBuchen: null })).toEqual([]);
  });
});

describe("JahrAbschliessen", () => {
  const seite = (issues: (typeof AFA | typeof BELEG)[], afaBuchen: AbschlussAfaStand | null, kapitalgesellschaft = true) =>
    renderToStaticMarkup(createElement(JahrAbschliessen, { data: { year: 2025, status: null, issues, afaBuchen, kapitalgesellschaft }, jahrName: "2025" }));

  it("nennt in der Rückfrage Zahl und Summe der AfA und schickt genau das Bestätigte", async () => {
    const html = seite([AFA], stand());
    expect(html).toMatch(/<button type="button" class="btn btn-primary" aria-describedby="[^"]+">2025 abschließen<\/button>/);
    expect(html).toContain("Haben bucht dabei auch die fehlende AfA 2025");
    const [dialog] = dialoge;
    expect(dialog).toMatchObject({
      title: "Jahr 2025 endgültig abschließen?",
      confirmLabel: "AfA buchen und 2025 abschließen",
      danger: true,
      facts: [
        { label: "Anlagen", value: "2" },
        { label: "AfA 2025", value: formatEuro(720_000), strong: true },
      ],
    });
    const folgen = text(dialog!.children);
    expect(folgen).toContain("nimmt das Jahr keine Buchung mehr an");
    expect(folgen).toContain("Die Abschreibungen für 2025 werden für 2 Anlagen gebucht und festgeschrieben");
    // Privatnutzung gibt es in der GmbH nicht
    expect(folgen).toContain("Abgänge, Sonder-AfA und IAB-Herabsetzung prüfst du vorher");
    expect(folgen).toContain("Bilanz und GuV auf dieser Seite enthalten die AfA noch nicht.");
    expect(folgen).toContain('<a href="/anlagen">unter Anlagen</a>');
    dialog!.onConfirm();
    await vi.waitFor(() => expect(close).toHaveBeenCalledWith({ data: { year: 2025, afa: { anlagen: 2, summe: 720_000, restbuchwert: 0, fahrzeuge: 0 } } }));
  });

  it("nennt den Restbuchwert der Abgänge, den der Abschluss mit der AfA ausbucht", async () => {
    seite([AFA], stand({ restbuchwert: 800_000 }));
    expect(dialoge[0]!.facts).toEqual([
      { label: "Anlagen", value: "2" },
      { label: "AfA 2025", value: formatEuro(720_000), strong: true },
      { label: "Restbuchwert der Abgänge", value: formatEuro(800_000), strong: true },
    ]);
    dialoge[0]!.onConfirm();
    await vi.waitFor(() =>
      expect(close).toHaveBeenCalledWith({ data: { year: 2025, afa: { anlagen: 2, summe: 720_000, restbuchwert: 800_000, fahrzeuge: 0 } } }),
    );
  });

  it("nennt im Einzelunternehmen auch die Privatnutzung gemieteter Fahrzeuge", () => {
    seite([AFA], stand({ anlagen: 0, summe: 0, fahrzeuge: ["Leasingwagen"] }), false);
    expect(dialoge[0]).toMatchObject({ confirmLabel: "Privatnutzung buchen und 2025 abschließen", facts: [] });
    expect(text(dialoge[0]!.children)).toContain("Die Privatnutzung 2025 von „Leasingwagen“ wird je Monat gebucht");
  });

  it("bleibt ohne fehlende AfA wie bisher und schickt keine AfA", async () => {
    expect(seite([], null)).not.toContain("AfA");
    expect(dialoge[0]!.confirmLabel).toBe("2025 abschließen");
    expect(text(dialoge[0]!.children)).not.toContain("AfA");
    dialoge[0]!.onConfirm();
    await vi.waitFor(() => expect(close).toHaveBeenCalledWith({ data: { year: 2025 } }));
  });

  it("sperrt den Knopf bei anderen Fehlern und wenn Steuern am Ergebnis hängen", () => {
    const gesperrt = /<button type="button" class="btn btn-primary" disabled="" aria-describedby="[^"]+">2025 abschließen<\/button>/;
    expect(seite([AFA, BELEG], stand())).toMatch(gesperrt);
    const mitSteuern = seite([AFA], stand({ steuern: "steuern", mitAbschluss: false }));
    expect(mitSteuern).toMatch(gesperrt);
    expect(mitSteuern).not.toContain("Haben bucht dabei");
  });
});

describe("OffenePunkte", () => {
  const karte = (issues: (typeof AFA | typeof LAUFEND)[], afaBuchen: AbschlussAfaStand | null) =>
    renderToStaticMarkup(createElement(OffenePunkte, { data: { year: 2025, stichtag: "2025-12-31", issues, afaBuchen, kapitalgesellschaft: true } }));

  it("bietet den Knopf an und sagt, dass auch der Abschluss die AfA bucht", () => {
    const html = karte([AFA], stand());
    expect(html).toContain("AfA 2025 buchen</button>");
    expect(html).toContain("Buche die AfA hier oder zusammen mit dem Abschluss.");
    expect(html).not.toContain("Vor dem Abschluss: AfA");
    expect(dialoge[0]).toMatchObject({ title: "AfA 2025 buchen?", confirmLabel: "AfA buchen" });
  });

  it.each([
    ["steuern", "Buche die AfA zuerst und danach die Steuerrückstellungen"],
    ["rueckstellung", "Für das Jahr ist schon eine Steuerrückstellung gebucht. Storniere sie, buche die AfA und danach die Rückstellung neu"],
    ["angaben", "Speichere zuerst Hebesatz und Verlustvorträge"],
    ["ruecktrag", "Buche die AfA zuerst und prüfe danach den Verlustrücktrag"],
  ] as const)("nennt die Reihenfolge, wenn Steuern am Ergebnis hängen: %s", (steuern, satz) => {
    const html = karte([AFA], stand({ steuern, mitAbschluss: false }));
    expect(html).toContain("Vor dem Abschluss: AfA 2025 fehlt für 2 Anlagen.");
    expect(html).toContain("AfA 2025 buchen</button>");
    expect(html).toContain(satz);
    // Storniert wird unter Buchungen, der Hinweis verlinkt dorthin (DESIGN.md, Gesperrte Knöpfe)
    expect(html.includes('<a href="/buchungen">Zu den Buchungen</a>')).toBe(steuern === "rueckstellung");
    // Der Satz beschreibt den Knopf (DESIGN.md, Knöpfe)
    const id = html.match(/aria-describedby="([^"]+)"[^>]*>AfA 2025 buchen/)?.[1];
    expect(html).toContain(`<p id="${id}"`);
  });

  it("erklärt im laufenden Jahr keine Reihenfolge und lässt keinen leeren Absatz stehen", () => {
    const html = karte([LAUFEND, AFA], stand({ steuern: "steuern", mitAbschluss: false }));
    expect(html).toContain("AfA 2025 buchen</button>");
    expect(html).not.toContain("<p");
    expect(html).not.toContain("aria-describedby");
  });

  it("nennt den Grund und verweist auf die Anlagen, wenn sich das Jahr nicht buchen lässt", () => {
    const zu = stand({ buchbar: false, mitAbschluss: false });
    const frueher = karte([AFA], zu);
    expect(frueher).not.toContain("<button");
    expect(frueher).toContain("Zuerst sind frühere Jahre zu buchen.");
    expect(frueher).toContain('<a href="/anlagen">Zu den Anlagen</a>');
    expect(karte([LAUFEND, AFA], zu)).toContain("Buchen lässt sich das Jahr ab dem letzten Monat des Wirtschaftsjahres und erst nach früheren Jahren.");
  });

  it("zeigt ohne offene Punkte keine Karte", () => {
    expect(karte([], null)).toBe("");
  });
});
