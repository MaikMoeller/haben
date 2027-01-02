import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_DESIGN } from "@haben/core";
import { describe, expect, it, vi } from "vitest";

// Nur die Positionen, die die Vorschau an den Server gibt: Server-Funktion und Blatt bleiben draußen
const gerendert: {
  lines: {
    description: string;
    arbeitsanteil: unknown;
    arbeitskosten: boolean;
    heading: string;
    textAfter: string;
    subtotalAfter: boolean;
    hidePrice: boolean;
  }[];
  design: object;
}[] = [];
const revisions: (string | null)[] = [];
const previewFlags: (boolean | undefined)[] = [];
vi.mock("../server/functions/invoices.ts", () => ({ renderDocumentPreview: () => undefined }));
vi.mock("../server/functions/logo.ts", () => ({ saveLetterheadDesign: () => undefined }));
vi.mock("./RenderedSheet.tsx", () => ({
  RenderedSheet: ({ input, revision, previewing }: { input: (typeof gerendert)[number]; revision: string | null; previewing?: boolean }) => {
    gerendert.push(input);
    revisions.push(revision);
    previewFlags.push(previewing);
    return null;
  },
}));

const { InvoiceEditorPreview } = await import("./InvoiceEditorPreview.tsx");

/** Entwurf der Gestaltung, wie useDesignDraft ihn liefert; das Blatt liest nur `sheetInput`, der Hinweis `preview` und `design` */
const draftOf = (sheetInput: object = {}, preview: object | null = null, design: object = DEFAULT_DESIGN) =>
  ({ sheetInput, preview, design }) as unknown as Parameters<typeof InvoiceEditorPreview>[0]["design"];

const zeile = (
  description: string,
  layout: {
    heading?: string;
    textAfter?: string;
    subtotalAfter?: boolean;
    hidePrice?: boolean;
    valid?: boolean;
    arbeitskosten?: boolean;
    arbeitsanteil?: object;
  } = {},
) => ({
  description,
  detail: "",
  itemNumber: "",
  quantity: 1000,
  unit: "Psch.",
  unitPrice: 80_000,
  taxRate: 1900,
  discount: null,
  kind: null,
  arbeitskosten: false,
  heading: "",
  textAfter: "",
  subtotalAfter: false,
  hidePrice: false,
  valid: true,
  ...layout,
});

describe("Vorschau im Editor (#2084)", () => {
  it("gibt die Gliederung einer unvollständigen Position wie beim Speichern an ihre Nachbarn", () => {
    gerendert.length = 0;
    const input = {
      kind: "rechnung",
      lines: [
        zeile("", { heading: "Paket Website", hidePrice: true, valid: false }),
        zeile("Gestaltung", { hidePrice: true }),
        zeile("Schulung", { subtotalAfter: true, valid: false }),
      ],
    } as unknown as Parameters<typeof InvoiceEditorPreview>[0]["input"];
    renderToStaticMarkup(createElement(InvoiceEditorPreview, { input, alreadyPaid: false, revision: null, design: draftOf() }));
    expect(gerendert.at(-1)!.lines.map(({ description, heading, subtotalAfter, hidePrice }) => ({ description, heading, subtotalAfter, hidePrice }))).toEqual([
      { description: "Gestaltung", heading: "Paket Website", subtotalAfter: true, hidePrice: true },
    ]);
  });

  it.each([
    { groupedNumbering: true, erwartet: [false] },
    { groupedNumbering: false, erwartet: [true] },
  ])("Zwischensumme eines ganz weggefallenen Abschnitts, gegliedert: $groupedNumbering", ({ groupedNumbering, erwartet }) => {
    gerendert.length = 0;
    const lines = [zeile("Estrich", { heading: "Keller" }), zeile("Fliesen", { heading: "Bad", subtotalAfter: true, valid: false })];
    const input = { kind: "rechnung", groupedNumbering, lines } as unknown as Parameters<typeof InvoiceEditorPreview>[0]["input"];
    renderToStaticMarkup(createElement(InvoiceEditorPreview, { input, alreadyPaid: false, revision: null, design: draftOf() }));
    expect(gerendert.at(-1)!.lines.map((line) => line.subtotalAfter)).toEqual(erwartet);
  });

  it("gibt die Textzeile einer Position mit ans Blatt (#1210)", () => {
    gerendert.length = 0;
    const input = { kind: "rechnung", lines: [zeile("Wartung", { textAfter: "Termin nach Absprache" }), zeile("Anfahrt")] } as unknown as Parameters<
      typeof InvoiceEditorPreview
    >[0]["input"];
    renderToStaticMarkup(createElement(InvoiceEditorPreview, { input, alreadyPaid: false, revision: null, design: draftOf() }));
    expect(gerendert.at(-1)!.lines.map((line) => line.textAfter)).toEqual(["Termin nach Absprache", ""]);
  });

  it("gibt den Arbeitsanteil einer Position mit ans Blatt (#3620)", () => {
    gerendert.length = 0;
    const arbeitsanteil = { kind: "prozent", value: 6000 };
    const input = { kind: "rechnung", lines: [zeile("Wartung", { arbeitskosten: true, arbeitsanteil }), zeile("Anfahrt")] } as unknown as Parameters<
      typeof InvoiceEditorPreview
    >[0]["input"];
    renderToStaticMarkup(createElement(InvoiceEditorPreview, { input, alreadyPaid: false, revision: null, design: draftOf() }));
    const zeilen: object[] = gerendert.at(-1)!.lines;
    expect(zeilen).toMatchObject([
      { arbeitskosten: true, arbeitsanteil },
      { arbeitskosten: false, arbeitsanteil: null },
    ]);
  });

  it("setzt das Blatt mit den ungespeicherten Änderungen samt Probe der Schrift", () => {
    gerendert.length = 0;
    const input = { kind: "rechnung", lines: [zeile("Gestaltung")] } as unknown as Parameters<typeof InvoiceEditorPreview>[0]["input"];
    renderToStaticMarkup(
      createElement(InvoiceEditorPreview, {
        input,
        alreadyPaid: false,
        revision: null,
        design: draftOf({ accent: "#1D4E89", font: "lora" }, { font: "lora" }),
      }),
    );
    expect(gerendert.at(-1)!.design).toEqual({ accent: "#1D4E89", font: "lora" });
  });

  it("setzt nach dem Speichern neu, auch wenn die Änderungen wieder leer sind wie vorher", () => {
    // Vor der Wahl und nach dem Speichern von Lora schickt das Blatt dieselben (leeren) Änderungen; nur der gespeicherte Stand unterscheidet sie
    const input = { kind: "rechnung", lines: [zeile("Gestaltung")] } as unknown as Parameters<typeof InvoiceEditorPreview>[0]["input"];
    revisions.length = 0;
    renderToStaticMarkup(createElement(InvoiceEditorPreview, { input, alreadyPaid: false, revision: "logo", design: draftOf({}, null, DEFAULT_DESIGN) }));
    renderToStaticMarkup(
      createElement(InvoiceEditorPreview, { input, alreadyPaid: false, revision: "logo", design: draftOf({}, null, { ...DEFAULT_DESIGN, font: "lora" }) }),
    );
    expect(revisions[0]).not.toBe(revisions[1]);
  });

  it("sagt dem Blatt, wann es eine Probe zeigt, damit es auch auf einem langsamen Rechner selbst neu setzt", () => {
    const input = { kind: "rechnung", lines: [zeile("Gestaltung")] } as unknown as Parameters<typeof InvoiceEditorPreview>[0]["input"];
    previewFlags.length = 0;
    renderToStaticMarkup(
      createElement(InvoiceEditorPreview, { input, alreadyPaid: false, revision: null, design: draftOf({ font: "lora" }, { font: "lora" }) }),
    );
    renderToStaticMarkup(createElement(InvoiceEditorPreview, { input, alreadyPaid: false, revision: null, design: draftOf() }));
    expect(previewFlags).toEqual([true, false]);
  });
  it("Wahl der geprobten Schrift: dasselbe Blatt wie während der Probe, kein neuer Stand (Review Runde 3)", () => {
    // Probe: Lora nur geprobt. Danach mit Klick oder Enter gewählt (die Liste bleibt neben dem Blatt offen). Das Blatt ist
    // in beiden Fällen dasselbe; useRenderedSheet erkennt das gemerkte Blatt nur am Schlüssel [input, revision]
    const input = { kind: "rechnung", lines: [zeile("Gestaltung")] } as unknown as Parameters<typeof InvoiceEditorPreview>[0]["input"];
    gerendert.length = 0;
    revisions.length = 0;
    renderToStaticMarkup(
      createElement(InvoiceEditorPreview, { input, alreadyPaid: false, revision: "logo", design: draftOf({ font: "lora" }, { font: "lora" }, DEFAULT_DESIGN) }),
    );
    renderToStaticMarkup(
      createElement(InvoiceEditorPreview, {
        input,
        alreadyPaid: false,
        revision: "logo",
        design: draftOf({ font: "lora" }, null, { ...DEFAULT_DESIGN, font: "lora" }),
      }),
    );
    const keys = gerendert.map((sentInput, i) => JSON.stringify([sentInput, revisions[i]]));
    expect(keys[1]).toBe(keys[0]);
  });
});
