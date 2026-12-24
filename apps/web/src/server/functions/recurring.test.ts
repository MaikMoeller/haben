import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { getRecurringDetail, getRecurringForm } from "./recurring.ts";

const artikel = vi.hoisted(() => [{ id: "artikel-1", description: "Wartung", discounts: [] }]);
const personen = vi.hoisted(() => [{ id: "person-1", contactId: "kunde-1", name: "Mara Beispiel", anrede: "", deactivated: false }]);

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const kette = { middleware: () => kette, validator: () => kette, handler: (fn: unknown) => fn };
    return kette;
  },
}));
vi.mock("../middleware.ts", () => ({ authMiddleware: {} }));
vi.mock("../today.ts", () => ({ today: () => "2026-12-23" }));
vi.mock("../modules/archiv/index.ts", () => ({
  fastbillRecurringOrigin: async () => null,
  mocoRecurringOrigin: async () => null,
  sevdeskRecurringOrigin: async () => null,
}));
vi.mock("../modules/auswertungen/index.ts", () => ({ kleinunternehmerStand: vi.fn() }));
vi.mock("../modules/kostenstellen/index.ts", () => ({ kostenstellenZurWahl: async () => [] }));
vi.mock("../modules/rechnungen/index.ts", () => ({
  createRecurring: vi.fn(),
  deleteRecurring: vi.fn(),
  getRecurring: async () => ({ recurring: { id: "vorlage-1" }, invoices: [] }),
  listRecurring: vi.fn(),
  recurringInputSchema: z.unknown(),
  runDueRecurring: vi.fn(),
  updateRecurring: vi.fn(),
}));
vi.mock("../modules/stammdaten/index.ts", () => ({
  contactPersonOptions: async () => personen,
  contactsLastUsed: async () => new Map(),
  editorArticles: async () => artikel,
  listMarkenprofile: async () => [],
  listContacts: async () => [{ id: "kunde-1", name: "Harbour Labs Ltd", language: "en" }],
  listTextBlocks: async () => [],
  listUnits: async () => [],
  loadCompany: async () => ({ paymentTermDays: 14, defaultFormat: "zugferd", kleinunternehmer: false }),
}));

describe("Daten für das Formular der Vorlage (#3826)", () => {
  it.each([
    ["neu", () => getRecurringForm()],
    ["gespeichert", () => getRecurringDetail({ data: "vorlage-1" })],
  ])("enthalten Artikel mit Rabatten je Kunde und die Sprache des Kunden (%s)", async (_fall, laden) => {
    const daten = await laden();
    expect(daten.articles).toEqual(artikel);
    expect(daten.contacts[0]).toMatchObject({ id: "kunde-1", language: "en" });
  });

  it.each([
    ["neu", () => getRecurringForm()],
    ["gespeichert", () => getRecurringDetail({ data: "vorlage-1" })],
  ])("enthalten die Ansprechpartner für die Auswahl unter dem Kunden (#3465, %s)", async (_fall, laden) => {
    expect((await laden()).contactPersons).toEqual(personen);
  });
});
