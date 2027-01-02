import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { FreeDraft } from "./-freier-entwurf.tsx";

// Der Entwurf ist geladen. Ohne Eingabe laufen weder Dialoge noch Server-Funktionen.
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => ({}), useRouter: () => ({}), useBlocker: () => ({ status: "idle" }), Link: () => null }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => () => {} }));
vi.mock("../../../server/functions/delivery-notes.ts", () => ({
  saveFreeDeliveryNote: vi.fn(),
  removeDeliveryNote: vi.fn(),
  finalizeDeliveryNoteDraft: vi.fn(),
  renderDeliveryNotePreview: vi.fn(),
}));
vi.mock("../../../components/EditContactDialog.tsx", () => ({ EditContactDialog: () => null }));
vi.mock("../../../components/NewContactDialog.tsx", () => ({ NewContactDialog: () => null }));
// Die Positionen (LineRows mit dnd-kit) prüft -freie-positionen.test.ts; hier geht es um den Empfänger
vi.mock("./-freie-positionen.tsx", async (original) => ({ ...(await original<object>()), FreeLines: () => null }));

const frei = { contacts: [], units: ["Stk."], articles: [], recipientNeedsContact: false };
const lager = { name: "Lager West", strasse: "Hafenstr. 1", plz: "6900", ort: "Bregenz", land: "AT", vorgabe: true };
const data = {
  status: "draft" as const,
  id: "00000000-0000-4000-8000-000000000001",
  number: null,
  issueDate: "2026-10-06",
  deliveryDate: "2026-10-07",
  intro: "",
  note: "",
  contactId: "00000000-0000-4000-8000-000000000002",
  customer: "Bodenseewerft Bregenz GmbH",
  customerLand: "AT",
  confirmationCancelled: false,
  customerContactId: "00000000-0000-4000-8000-000000000002",
  textBlocks: [],
  lieferanschriften: [lager],
  deliveryAddress: lager,
  externalId: null,
  externalSource: null,
  replaces: null,
  confirmation: null,
  invoice: null,
  recipient: null,
  lines: [],
  overDeliveries: [],
  billedOn: null,
  billing: null,
  freeChoices: frei,
  version: null,
};

it("zeigt im Kundenfeld des bestehenden Entwurfs auch den archivierten Kunden (Review #3100)", () => {
  const html = renderToStaticMarkup(createElement(FreeDraft, { data, choices: frei }));
  expect(html).toContain("Lager West");
  expect(html).not.toContain("der Kunde sitzt in");
  expect(html).toContain('value="Bodenseewerft Bregenz GmbH"');
  expect(html).not.toContain("Bodenseewerft Bregenz GmbH bearbeiten");
  // Kopf- und Fußtext wie in der Rechnung (#3119): leer hinter dem leisen Knopf
  expect(html).toContain("Fußtext hinzufügen");
  expect(html).toContain("Kopftext hinzufügen");
  expect(html).not.toContain("Hinweis auf dem Lieferschein");
});

/* Frisch geladen ist nichts geändert: „Entwurf speichern“ gesperrt, im Seitenkopf und in der Leiste am Handy (DESIGN.md: Gesperrte Knöpfe) */
it("sperrt „Entwurf speichern“, solange nichts geändert ist", () => {
  const html = renderToStaticMarkup(createElement(FreeDraft, { data, choices: frei }));
  const buttons = html.match(/<button[^>]*>Entwurf speichern<\/button>/g) ?? [];
  expect(buttons).toHaveLength(2);
  for (const button of buttons) expect(button).toMatch(/ disabled=""/);
});
