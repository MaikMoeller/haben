import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { InvoiceEditorProps } from "./invoice-editor-types.ts";

// Zustand und Kopf des Editors ohne Router und Server-Funktionen
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: async () => {} }),
  Link: ({ children }: { children: string }) => createElement("a", null, children),
}));
vi.mock("./PreviewButton.tsx", () => ({ PreviewButton: () => null }));
vi.mock("./MoreActionsMenu.tsx", () => ({ MoreActionsMenu: () => null }));
vi.mock("./InvoiceEditorActions.tsx", () => ({ entwurfMenue: () => [] }));

import { InvoiceEditorHead } from "./InvoiceEditorHead.tsx";
import { useInvoiceEditorState } from "./use-invoice-editor-state.ts";

type HeadProps = Parameters<typeof InvoiceEditorHead>[0];

const initial = { variant: "schluss", issueDate: "2026-10-05", paymentTermDays: 14, format: "zugferd", note: "", lines: [], deducts: ["abschlag"] };
const kontext = { contacts: [], articles: [], company: {}, companySkonto: [], planTemplates: [] };
const meldung = "Abschlagsrechnung 2026-001 ist inzwischen berichtigt";

type Entwurf = Partial<InvoiceEditorProps["entwurf"]>;

function Kopf({ entwurf }: { entwurf: Entwurf }) {
  const state = useInvoiceEditorState({ kind: "rechnung", initial, kontext, entwurf } as unknown as InvoiceEditorProps);
  const editor = { ...state, letterIssues: [], sellerIssues: [], title: "Schlussrechnung", nextNumber: "2026-002" };
  return createElement(InvoiceEditorHead, { editor, preview: {}, onCopy: null } as unknown as HeadProps);
}

function kopf(entwurf: Entwurf) {
  const html = renderToStaticMarkup(createElement(Kopf, { entwurf }));
  return { speichernGesperrt: /<button[^>]*disabled=""[^>]*>Speichern</.test(html), html };
}

const stand: { dirty: boolean; geaendert: boolean; version: string | null }[] = [];

function Zustand({ entwurf }: { entwurf: Entwurf }) {
  const { dirty, geaendert, shownVersion } = useInvoiceEditorState({ kind: "rechnung", initial, kontext, entwurf } as unknown as InvoiceEditorProps);
  stand.push({ dirty, geaendert, version: shownVersion.current });
  return null;
}

describe("Kopf eines gespeicherten Entwurfs", () => {
  it("lässt nach einer Korrektur der Abschlagsrechnung gleich speichern und nennt den Grund (#3861)", () => {
    const { speichernGesperrt, html } = kopf({ id: "schluss", version: "1", issues: [meldung], abzugVeraltet: true });
    expect(speichernGesperrt).toBe(false);
    expect(html).toContain(meldung);
  });

  it("sperrt „Speichern“ ohne Änderung", () => {
    const { speichernGesperrt, html } = kopf({ id: "schluss", version: "1", issues: [], abzugVeraltet: false });
    expect(html).toContain(">Speichern<");
    expect(speichernGesperrt).toBe(true);
  });

  it("gibt „Speichern“ auch frei, wenn die Korrektur erst beim Nachladen im Hintergrund ankommt (#3861)", async () => {
    const document = { activeElement: null, addEventListener: () => {}, removeEventListener: () => {} };
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", { event: undefined, document, addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = { nodeType: 1, nodeName: "DIV", tagName: "DIV", addEventListener: () => {}, ownerDocument: { addEventListener: () => {} } };
    const root = createRoot(container as unknown as HTMLElement);
    const lade = (version: string, abzugVeraltet: boolean) =>
      act(async () => root.render(createElement(Zustand, { entwurf: { id: "schluss", version, issues: [], abzugVeraltet } })));
    await lade("vorher", false);
    expect(stand.at(-1)).toEqual({ dirty: false, geaendert: false, version: "vorher" });
    // Das Formular zeigt jetzt den verbliebenen Betrag, „Festschreiben“ prüft gegen diesen Stand (draft-version.ts)
    await lade("mit Korrektur", true);
    expect(stand.at(-1)).toEqual({ dirty: true, geaendert: false, version: "mit Korrektur" });
    vi.unstubAllGlobals();
  });
});
