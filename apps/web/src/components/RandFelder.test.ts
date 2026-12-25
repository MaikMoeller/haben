import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_DESIGN, type LayoutDocumentType, type LetterheadDesign } from "@haben/core";
import { describe, expect, it } from "vitest";
import type { LayoutHints } from "./LayoutHint.tsx";
import { randAusEingabe, RandFelder } from "./RandFelder.tsx";

const zeigen = (design: Partial<LetterheadDesign>, props: { disabled?: boolean; art?: LayoutDocumentType; hints?: LayoutHints } = {}) =>
  renderToStaticMarkup(createElement(RandFelder, { design: { ...DEFAULT_DESIGN, ...design }, onChange: () => {}, error: () => undefined, ...props }));

const elegant = { kind: "eingebaut", id: "elegant" } as const;
const eigenes = { kind: "eigen", id: "8d0f6a4e-2c11-4c3e-9a55-3f1c2b7d9e01" } as const;

describe("Ränder neben dem Briefpapier (#665)", () => {
  it("nennt je Feld, was neben dem anderen Rand geht und was mit leerem Feld gilt", () => {
    const html = zeigen({ backgroundMarginRight: 55 });
    expect(html).toContain("10 bis 30\u00a0mm, leer 25\u00a0mm");
    expect(html).toContain("10 bis 60\u00a0mm, leer 20\u00a0mm");
    expect(html).toContain('value="55"');
  });

  it("nennt einen zu breiten Rand schon beim Tippen, einen zu kleinen erst beim Speichern", () => {
    const breit = zeigen({ backgroundMarginRight: 62 });
    expect(breit).toContain("Zu breit: höchstens 60\u00a0mm");
    expect(breit).not.toContain("10 bis 60");
    expect(breit.match(/aria-invalid="true"/g)).toHaveLength(1);
    expect(zeigen({ backgroundMarginRight: 5 })).not.toContain("Zu klein");
  });

  it("nimmt aus der Eingabe die erste Zahl, Kommastellen und Einheit fallen weg", () => {
    const eingaben = { "55": 55, "55,5": 55, "5,5": 5, "55 mm": 55, "555": 55, mm: null, "": null };
    for (const [text, rand] of Object.entries(eingaben)) expect(randAusEingabe(text), text).toBe(rand);
  });

  it("sagt, auf welche Belege sie wegen der Randspalte nicht wirken und was hilft", () => {
    const layouts = { ...DEFAULT_DESIGN.layouts, rechnung: elegant, mahnung: elegant };
    expect(zeigen({ layouts })).toContain("Die Ränder wirken nicht auf Rechnungen und Mahnungen: Dort steht der Fuß in der Randspalte.");
    expect(zeigen({ layouts, layoutOptions: { elegant: { fuss: "unten" } } })).not.toContain("wirken nicht");
    // Neben der Vorschau zählt nur ihre Belegart
    expect(zeigen({ layouts }, { art: "rechnung" })).toContain("wirken nicht auf Rechnungen:");
    expect(zeigen({ layouts }, { art: "angebot" })).not.toContain("wirken nicht");
    // Beim Speichern bleibt er stehen, sonst springt die Karte und der Screenreader sagt ihn neu an
    expect(zeigen({ layouts }, { disabled: true })).toContain("wirken nicht auf Rechnungen und Mahnungen:");
  });

  it("beide Felder nennen Zweck und Randspalte in aria-describedby; der Platz für den Hinweis ist immer da", () => {
    const layouts = { ...DEFAULT_DESIGN.layouts, rechnung: elegant };
    const beschrieben = (html: string) => [...html.matchAll(/<input[^>]*aria-describedby="([^"]*)"/g)].map((m) => m[1]!);
    for (const ids of beschrieben(zeigen({ layouts }))) expect(ids).toMatch(/-randspalte .*-zweck/);
    const ohne = zeigen({});
    expect(beschrieben(ohne)).toHaveLength(2);
    for (const ids of beschrieben(ohne)) expect(ids).not.toContain("-randspalte");
    expect(ohne).toMatch(/<div id="[^"]*-randspalte" class="field-hint" aria-live="polite"><\/div>/);
  });

  it("sperrt die Felder und nennt den Grund, wenn kein eigenes Layout die Ränder verwendet", () => {
    const hints = { backgroundMargins: { aus: true, text: "Das Layout „Alt“ verwendet weder look.marginLeft noch look.marginRight." } } as LayoutHints;
    const html = zeigen({ layouts: { ...DEFAULT_DESIGN.layouts, rechnung: eigenes } }, { hints });
    expect(html.match(/<input[^>]*disabled/g)).toHaveLength(2);
    expect(html.match(/aria-describedby="[^"]*layout-hint-backgroundMargins/g)).toHaveLength(2);
    expect(html).toContain("Das Layout „Alt“ verwendet weder");
  });
});
