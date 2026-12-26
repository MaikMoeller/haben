import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { getDeliveryNoteDetail } from "./delivery-notes.ts";

const mocks = vi.hoisted(() => ({
  getDeliveryNote: vi.fn(),
  getContact: vi.fn(),
  listCustomerChoicesWithDelivery: vi.fn(),
  deliveryNoteNumberNeedsCustomer: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const kette = { middleware: () => kette, validator: () => kette, handler: (fn: unknown) => fn };
    return kette;
  },
}));
vi.mock("../middleware.ts", () => ({ authMiddleware: {} }));
vi.mock("../../lib/land.ts", () => ({ land: { inland: "NL" } }));
vi.mock("../modules/rechnungen/index.ts", () => ({
  deliveryNoteDraftSchema: z.unknown(),
  deliveryNotePreviewSchema: z.unknown(),
  freeDeliveryNoteDraftSchema: z.unknown(),
  getDeliveryNote: mocks.getDeliveryNote,
  invoicesOfNotes: async () => new Map(),
  deliveryNoteNumberNeedsCustomer: mocks.deliveryNoteNumberNeedsCustomer,
  withDraftVersion: async (_kind: string, _id: string, read: () => Promise<unknown>) => ({ version: "stand-1", result: await read() }),
}));
vi.mock("../modules/stammdaten/index.ts", () => ({
  getContact: mocks.getContact,
  listCustomerChoicesWithDelivery: mocks.listCustomerChoicesWithDelivery,
  listUnits: async () => [],
  listArticles: async () => [],
  listTextBlocks: async () => [],
  activeUnitLabels: () => [],
  articleOptions: () => [],
}));

describe("Kundenauswahl im freien Lieferschein", () => {
  const entwurfId = "419c7431-7f70-4cf5-acd9-4c228e103ee4";
  const lieferanschriften = [{ name: "Lager", land: "FR" }];
  const kontaktwahl = [{ id: "gespeichert", land: "FR", lieferanschriften }];

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getDeliveryNote.mockResolvedValue({ status: "draft", confirmation: null, contactId: null });
    mocks.listCustomerChoicesWithDelivery.mockResolvedValue(kontaktwahl);
    mocks.deliveryNoteNumberNeedsCustomer.mockResolvedValue(false);
  });

  it.each([false, true])("verwendet NL im leeren Entwurf und reicht die Auswahl mit recipientNeedsContact=%s weiter", async (recipientNeedsContact) => {
    mocks.deliveryNoteNumberNeedsCustomer.mockResolvedValue(recipientNeedsContact);
    const detail = await getDeliveryNoteDetail({ data: entwurfId });
    expect(detail.customerLand).toBe("NL");
    expect(detail.lieferanschriften).toEqual([]);
    expect(detail.freeChoices).toEqual({ contacts: kontaktwahl, units: [], articles: [], recipientNeedsContact });
    expect(mocks.getContact).not.toHaveBeenCalled();
  });

  it.each([
    { kontaktland: "FR", erwartet: "FR" },
    { kontaktland: undefined, erwartet: "NL" },
  ])("liefert für einen archivierten Kunden das Land $erwartet und die gespeicherten Lieferanschriften", async ({ kontaktland, erwartet }) => {
    mocks.getDeliveryNote.mockResolvedValue({ status: "draft", confirmation: null, contactId: "archiviert" });
    mocks.getContact.mockResolvedValue({ contact: { land: kontaktland, lieferanschriften } });

    const detail = await getDeliveryNoteDetail({ data: entwurfId });
    expect(mocks.getContact).toHaveBeenCalledWith("archiviert");
    expect(detail.customerLand).toBe(erwartet);
    expect(detail.lieferanschriften).toEqual(lieferanschriften);
    expect(detail.freeChoices?.contacts).toEqual(kontaktwahl);
  });
});
