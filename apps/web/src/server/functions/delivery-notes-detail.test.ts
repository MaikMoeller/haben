import { beforeEach, expect, it, vi } from "vitest";
import { getDeliveryNote, getOrderConfirmation } from "../modules/rechnungen/index.ts";
import { getContact, listTextBlocks } from "../modules/stammdaten/index.ts";
import { getDeliveryNoteDetail } from "./delivery-notes.ts";

// Führt den registrierten Handler aus, ohne HTTP-Laufzeit (wie belegseiten.test.ts)
vi.mock("@tanstack/react-start", () => {
  const chain = { middleware: () => chain, validator: () => chain, handler: (h: unknown) => h };
  return { createServerFn: () => chain };
});
vi.mock("../middleware.ts", () => ({ authMiddleware: {} }));
vi.mock("../modules/rechnungen/index.ts", () => ({
  getDeliveryNote: vi.fn(),
  getOrderConfirmation: vi.fn(),
  invoicesOfNotes: vi.fn(async () => new Map()),
  billingState: vi.fn(async () => null),
  deliveryNoteNumberNeedsCustomer: vi.fn(async () => false),
  deliveryNoteDraftSchema: {},
  freeDeliveryNoteDraftSchema: {},
  deliveryNotePreviewSchema: {},
  withDraftVersion: async (_kind: string, _id: string, read: () => Promise<unknown>) => ({ version: "stand-1", result: await read() }),
}));
vi.mock("../modules/stammdaten/index.ts", () => ({
  getContact: vi.fn(async () => ({ contact: { lieferanschriften: [], land: "DE" } })),
  listTextBlocks: vi.fn(async () => [
    { id: "b1", name: "Kopf", kind: "kopf", text: "Hallo", contactId: null, archivedAt: null },
    { id: "b2", name: "Fuß Kunde", kind: "fuss", text: "Danke", contactId: "k-77", archivedAt: null },
  ]),
  listCustomerChoicesWithDelivery: vi.fn(async () => []),
  listUnits: vi.fn(async () => []),
  listArticles: vi.fn(async () => []),
  activeUnitLabels: vi.fn(() => []),
  articleOptions: vi.fn(() => []),
}));

const detail = getDeliveryNoteDetail as unknown as (a: { data: { id: string } }) => Promise<Record<string, unknown>>;
const id = "31190000-0000-4000-8000-000000000001";

beforeEach(() => vi.clearAllMocks());

it("liefert im Entwurf zur Auftragsbestätigung deren Kunden und nur Fußtext-Bausteine", async () => {
  vi.mocked(getDeliveryNote).mockResolvedValue({ status: "draft", confirmation: { id: "ab-1" }, contactId: null } as never);
  vi.mocked(getOrderConfirmation).mockResolvedValue({ contactId: "k-77" } as never);
  const r = await detail({ data: { id } });
  expect(r.customerContactId).toBe("k-77");
  expect(r.textBlocks).toEqual([{ id: "b2", name: "Fuß Kunde", kind: "fuss", text: "Danke", contactId: "k-77" }]);
  expect(getContact).toHaveBeenCalledWith("k-77");
  // Mit diesem Stand schreibt das Formular fest (draft-version.ts)
  expect(r.version).toBe("stand-1");
});

it("liefert im freien Entwurf den gespeicherten Kunden", async () => {
  vi.mocked(getDeliveryNote).mockResolvedValue({ status: "draft", confirmation: null, contactId: "k-12" } as never);
  const r = await detail({ data: { id } });
  expect(r.customerContactId).toBe("k-12");
});

it("lädt für einen festgeschriebenen Lieferschein keine Textbausteine und keinen Kunden", async () => {
  vi.mocked(getDeliveryNote).mockResolvedValue({ status: "final", confirmation: { id: "ab-1" }, contactId: "k-12" } as never);
  const r = await detail({ data: { id } });
  expect(r.textBlocks).toEqual([]);
  expect(r.customerContactId).toBeNull();
  expect(r.version).toBeNull();
  expect(listTextBlocks).not.toHaveBeenCalled();
});
