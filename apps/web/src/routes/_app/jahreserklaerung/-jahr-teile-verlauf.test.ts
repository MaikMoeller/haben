import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Data } from "../../../components/jahreserklaerung/typen.ts";
import { History } from "./-jahr-teile.tsx";

vi.mock("../../../server/functions/assets.ts", () => ({ bookDepreciationFn: vi.fn() }));
vi.mock("./-jahr-senden.tsx", () => ({ FORM_LABEL: { euer: "Anlage EÜR", ust: "Umsatzsteuererklärung" }, SubmitPanel: () => null }));

/*
 * Verlauf der Jahreserklärung (DESIGN.md, Verlauf): Der Vermerk einer Abgabe außerhalb von Haben heißt „Abgegeben“ mit dem
 * Tag laut Protokoll und steht ganz oben, auch wenn er älter ist als die Versuche und der Verlauf gekürzt ist (#3926).
 */

type Eintrag = Data["history"][number];

const eintrag = (werte: Partial<Eintrag> & Pick<Eintrag, "id" | "kind" | "createdAt">) =>
  ({
    form: "euer",
    betriebId: null,
    betriebName: null,
    ok: true,
    code: 0,
    message: "",
    correctsId: null,
    transferTicket: null,
    filedOn: null,
    hasPdf: false,
    ...werte,
  }) as Eintrag;

const vermerk = eintrag({
  id: "v",
  kind: "vermerk",
  filedOn: "2026-05-12",
  transferTicket: "et7f3k9m2q8w4x1z",
  hasPdf: true,
  createdAt: new Date("2026-06-03T07:15:00Z"),
});

/** Die Zeilen des Verlaufs als Text, in der Reihenfolge der Seite */
const zeilen = (history: Eintrag[]) =>
  renderToStaticMarkup(createElement(History, { data: { year: 2025, history } as Data }))
    .split('<div class="history-row verlauf-zeile">')
    .slice(1)
    .map((zeile) =>
      zeile
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );

describe("Verlauf der Jahreserklärung (#3926)", () => {
  it("zeigt den Vermerk als „Abgegeben“ mit dem Tag der Abgabe, die Erfassung steht bei den Angaben", () => {
    const [zeile] = zeilen([vermerk]);
    expect(zeile).toBe(
      "Anlage EÜR außerhalb von Haben vermerkt 03.06.2026, 09:15, Ticket et7f3k9m2q8w4x1z Protokoll (öffnet in neuem Tab) Abgegeben 12.05.2026",
    );
  });

  it("zeigt das Merkmal „außerhalb von Haben“ und den Ton „ok“", () => {
    const html = renderToStaticMarkup(createElement(History, { data: { year: 2025, history: [vermerk] } as Data }));
    expect(html).toContain('Anlage EÜR <span class="trait">außerhalb von Haben</span>');
    expect(html).toContain("status status-ok status-edge");
  });

  it("kennzeichnet eine Berichtigung aus Haben als solche", () => {
    const [zeile] = zeilen([eintrag({ id: "b", kind: "send", correctsId: "a", createdAt: new Date("2026-06-05T08:30:00Z") })]);
    expect(zeile).toContain("Übermittlung (Berichtigung)");
  });

  // Die Spalte darf leer sein (die Karte der Erklärung sagt dann „Tag der Abgabe nicht vermerkt“): kein erfundenes Datum
  it("nennt ohne gespeicherten Tag keinen", () => {
    const [zeile] = zeilen([{ ...vermerk, filedOn: null }]);
    expect(zeile).toMatch(/ Abgegeben$/);
  });

  it("nennt im Titel den Betrieb des Vermerks", () => {
    const [zeile] = zeilen([{ ...vermerk, betriebName: "Beratung" }]);
    expect(zeile).toMatch(/^Anlage EÜR · Beratung außerhalb von Haben vermerkt /);
  });

  it("stellt den Vermerk über neuere Versuche, auch wenn der Verlauf gekürzt ist", () => {
    // Neueste zuerst, wie vom Server: sieben Prüfungen nach dem Vermerk, der Verlauf zeigt davon nur die ersten fünf Zeilen
    const pruefungen = [7, 6, 5, 4, 3, 2, 1].map((tag) =>
      eintrag({ id: `p${tag}`, kind: "validate", form: "ust", createdAt: new Date(`2026-06-1${tag}T07:00:00Z`) }),
    );
    const html = renderToStaticMarkup(createElement(History, { data: { year: 2025, history: [...pruefungen, vermerk] } as Data }));
    const sichtbar = html.slice(0, html.indexOf("3 weitere"));
    expect(sichtbar).toContain("Abgegeben");
    expect(sichtbar.indexOf("Abgegeben")).toBeLessThan(sichtbar.indexOf("Prüfung"));
  });

  it("zeigt Prüfung und Übermittlung aus Haben weiter mit „OK“ oder „Fehler“ und dem Zeitpunkt", () => {
    const [gesendet, gescheitert] = zeilen([
      eintrag({ id: "s", kind: "send", createdAt: new Date("2026-06-05T08:30:00Z") }),
      eintrag({ id: "f", kind: "validate", ok: false, code: 610001002, message: "Plausibilitätsfehler", createdAt: new Date("2026-06-04T08:00:00Z") }),
    ]);
    expect(gesendet).toBe("Anlage EÜR Übermittlung OK 05.06.2026, 10:30");
    expect(gescheitert).toBe("Anlage EÜR Prüfung Plausibilitätsfehler Code 610001002 Fehler 04.06.2026, 10:00");
  });
});
