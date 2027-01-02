import { LINE_QUANTITY_MAX } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { FreeDraft } from "./-freier-entwurf.tsx";

// Review #3189: was die Vorschau bekommt, muss der Server annehmen; sonst steht statt des letzten Blatts eine Fehlermeldung
const seen = vi.hoisted(() => ({ preview: undefined as unknown }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => ({}), useRouter: () => ({}), Link: () => null }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => () => {} }));
vi.mock("../../../server/functions/delivery-notes.ts", () => ({
  saveFreeDeliveryNote: vi.fn(),
  removeDeliveryNote: vi.fn(),
  finalizeDeliveryNoteDraft: vi.fn(),
  renderDeliveryNotePreview: vi.fn(),
}));
vi.mock("../../../components/EditContactDialog.tsx", () => ({ EditContactDialog: () => null }));
vi.mock("../../../components/NewContactDialog.tsx", () => ({ NewContactDialog: () => null }));
vi.mock("./-entwurf-rahmen.tsx", async (original) => ({
  ...(await original<object>()),
  DraftFrame: (props: { preview: unknown }) => {
    seen.preview = props.preview;
    return null;
  },
}));

it("gibt der Vorschau keine Menge über dem Höchstwert, die der Server ablehnt", () => {
  const frei = { contacts: [], units: ["Stk."], articles: [], recipientNeedsContact: false };
  const data = {
    status: "draft" as const,
    id: "00000000-0000-4000-8000-000000000001",
    number: null,
    issueDate: "2026-10-06",
    deliveryDate: "2026-10-07",
    note: "",
    contactId: null,
    customer: "Segelschule Kiel",
    customerLand: "DE",
    confirmationCancelled: false,
    customerContactId: null,
    textBlocks: [],
    lieferanschriften: [],
    deliveryAddress: null,
    externalId: null,
    externalSource: null,
    replaces: null,
    confirmation: null,
    invoice: null,
    recipient: { name: "Segelschule Kiel", strasse: "Hafenweg 2", plz: "24103", ort: "Kiel", land: "DE" },
    // Wie eingetippt: „2.000.000“ Stk., das Formular meldet „Menge darf höchstens … sein.“
    lines: [
      { position: 1, description: "Rettungsinsel", quantity: 1_000, unit: "Stk." },
      { position: 2, description: "Schwimmwesten", quantity: 2_000_000_000, unit: "Stk." },
    ],
    overDeliveries: [],
    freeChoices: frei,
  };
  renderToStaticMarkup(createElement(FreeDraft, { data: data as never, choices: frei }));
  const preview = seen.preview as { draft: { lines: { description: string; quantity: number }[] } };
  // Die fertige Position bleibt im Blatt, die zu große fällt weg, bis sie stimmt
  expect(preview.draft.lines.map((line) => line.description)).toEqual(["Rettungsinsel"]);
  for (const line of preview.draft.lines) expect(line.quantity).toBeLessThanOrEqual(LINE_QUANTITY_MAX);
});
