import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { DraftSheet, PREVIEW_INCOMPLETE } from "./-entwurf-rahmen.tsx";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => ({}), useRouter: () => ({}), Link: () => null }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => () => {} }));
vi.mock("../../../server/functions/delivery-notes.ts", () => ({
  removeDeliveryNote: vi.fn(),
  finalizeDeliveryNoteDraft: vi.fn(),
  renderDeliveryNotePreview: vi.fn(),
}));

const id = "00000000-0000-4000-8000-000000000001";

/* Vorschau vor dem ersten Blatt (Review #3189): Sie nennt, was fehlt, statt immer nach dem Empfänger zu fragen */
it("verlangt den Empfänger nur, wenn er fehlt, und sonst stimmige Angaben", () => {
  const html = (missing: string) => renderToStaticMarkup(createElement(DraftSheet, { id, preview: { missing } }));
  expect(html("Das Blatt erscheint, sobald ein Empfänger gewählt ist.")).toContain("sobald ein Empfänger gewählt ist");
  expect(html(PREVIEW_INCOMPLETE)).toContain("sobald die Angaben stimmen");
  expect(html(PREVIEW_INCOMPLETE)).not.toContain("Empfänger");
});
