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
  getRecurring: async () => ({ recurring: { id: "vorlage-1", contactId: "kunde-alt" }, invoices: [] }),
  listRecurring: vi.fn(),
  listRecurringAttachments: async () => [{ id: "anhang-1", filename: "AGB.pdf", size: 1000, sha256: "ab", createdAt: new Date(), nextOnly: true }],
  recurringInputSchema: z.unknown(),
  recurringPreview: vi.fn(),
  recurringPreviewSchema: z.unknown(),
  runDueRecurring: vi.fn(),
  updateRecurring: vi.fn(),
}));
vi.mock("../modules/stammdaten/index.ts", () => ({
  contactPersonOptions: async () => personen,
  contactsLastUsed: async () => new Map(),
  editorArticles: async () => artikel,
  // Archiviert: steht nicht in listContacts
  getContact: async (id: string) => ({ contact: { id, buyerOrderReference: "B-1", contractReference: null } }),
  listContacts: async () => [{ id: "kunde-1", name: "Harbour Labs Ltd", language: "en", letterheadProfileId: "profil-1" }],
  listTextBlocks: async () => [],
  listUnits: async () => [],
  loadCompany: async () => ({ paymentTermDays: 14, defaultFormat: "zugferd", kleinunternehmer: false }),
  markenprofileFuerEditor: async () => [
    { id: "profil-1", name: "Studio", isDefault: true, bankverbindungId: null, defaultKost1Id: "kost-1", defaultKost2Id: "kost-2" },
  ],
}));

describe("Daten für das Formular der Vorlage (#3826)", () => {
  it.each([
    ["neu", () => getRecurringForm()],
    ["gespeichert", () => getRecurringDetail({ data: "vorlage-1" })],
  ])("enthalten Artikel mit Rabatten je Kunde, die Sprache des Kunden und die Kostenstellen seines Markenprofils (%s)", async (_fall, laden) => {
    const daten = await laden();
    expect(daten.articles).toEqual(artikel);
    expect(daten.contacts[0]).toMatchObject({ id: "kunde-1", language: "en", letterheadProfileId: "profil-1" });
    expect(daten.markenprofile).toEqual([
      { id: "profil-1", name: "Studio", isDefault: true, bankverbindungId: null, defaultKost1Id: "kost-1", defaultKost2Id: "kost-2" },
    ]);
  });

  it.each([
    ["neu", () => getRecurringForm()],
    ["gespeichert", () => getRecurringDetail({ data: "vorlage-1" })],
  ])("enthalten die Ansprechpartner für die Auswahl unter dem Kunden (#3465, %s)", async (_fall, laden) => {
    expect((await laden()).contactPersons).toEqual(personen);
  });

  it("enthalten die Bestell- und Vertragsnummer des gespeicherten Kunden, auch wenn er archiviert ist (#688)", async () => {
    const { gespeicherterKunde } = (await getRecurringDetail({ data: "vorlage-1" })) as Awaited<ReturnType<typeof getRecurringDetail>>;
    expect(gespeicherterKunde).toEqual({ id: "kunde-alt", buyerOrderReference: "B-1", contractReference: "" });
  });

  it("nennen die Anhänge der Vorlage, ohne den Hash der Datei (#2165)", async () => {
    const { attachments } = await getRecurringDetail({ data: "vorlage-1" });
    expect(attachments).toEqual([{ id: "anhang-1", filename: "AGB.pdf", size: 1000, nextOnly: true }]);
  });
});
