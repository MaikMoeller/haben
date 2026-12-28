import { beforeEach, expect, it, vi } from "vitest";
import { getBankTransaction } from "./bank.ts";

const mocks = vi.hoisted(() => ({
  listAccounts: vi.fn(),
  loadCompany: vi.fn(),
  transactionDetail: vi.fn(),
  umsatzZuordnung: vi.fn(),
}));

// Der Test führt die registrierten Handler aus und ersetzt die HTTP-Laufzeit.
vi.mock("@tanstack/react-start", () => {
  const kette = { middleware: () => kette, validator: () => kette, handler: (handler: unknown) => handler };
  return { createServerFn: () => kette };
});
vi.mock("../middleware.ts", () => ({ authMiddleware: {} }));
vi.mock("./bank-zuordnung.ts", () => ({ umsatzZuordnung: mocks.umsatzZuordnung, zuordnungAuswahl: vi.fn() }));
vi.mock("./bank-karten.ts", () => ({ abrufUndKarten: vi.fn(), kontenAngaben: vi.fn() }));
vi.mock("../modules/stammdaten/index.ts", async () => {
  const { z } = await import("zod");
  return {
    gbrPartnerNumberSchema: z.uuid(),
    gesehenerKontaktSchema: z.object({}),
    neueBankverbindungSchema: z.object({}),
    listGbrPartners: vi.fn(),
    loadCompany: mocks.loadCompany,
  };
});
vi.mock("../modules/bank/index.ts", () => ({
  accountSchema: {},
  accountSettingsSchema: {},
  allocate: vi.fn(),
  allocateTransfer: vi.fn(),
  allocateDirectDebitBatch: vi.fn(),
  allocateDirectDebitReturn: vi.fn(),
  allocateSplit: vi.fn(),
  allocationSchema: {},
  noteSchema: {},
  saveAllocationNote: vi.fn(),
  gemeldeteVoranmeldungen: vi.fn(),
  gemeldeteUstJahre: vi.fn(),
  createAccount: vi.fn(),
  createProviderAccount: vi.fn(),
  providerAccountSchema: {},
  listAccounts: mocks.listAccounts,
  hebePrivatAuf: vi.fn(),
  markierePrivat: vi.fn(),
  excludeBlocker: vi.fn(),
  listExcludedAccounts: vi.fn(),
  listLoans: vi.fn(),
  offeneUeberzahlungen: vi.fn(),
  SORTIERRICHTUNGEN: ["auf", "ab"],
  UMSATZ_SORTIERFELDER: ["datum", "gegenpartei", "betrag", "status"],
  umsatzauswahl: vi.fn(),
  listenGrenze: vi.fn(),
  updateAccount: vi.fn(),
  reverseAllocation: vi.fn(),
  splitSchema: {},
  transactionDetail: mocks.transactionDetail,
  transferSchema: {},
  allocateWithRest: vi.fn(),
  allocateFeesToDocument: vi.fn(),
  feesSchema: {},
  restSchema: {},
  reverseWriteOff: vi.fn(),
  writeOff: vi.fn(),
  writeOffSchema: {},
  neutralizeSchema: {},
  neutralizeTransactions: vi.fn(),
  reverseNeutralization: vi.fn(),
  deleteEnableBankingSettings: vi.fn(),
  enableBankingSettingsSchema: {},
  enableBankingSettingsSummary: vi.fn(),
  saveEnableBankingSettings: vi.fn(),
  chooseConnectionAccounts: vi.fn(),
  kontenwahlLaden: vi.fn(),
  listBanks: vi.fn(),
  removeConnection: vi.fn(),
  startConnection: vi.fn(),
  syncConnection: vi.fn(),
  fintsConfigured: vi.fn(),
  resolveConflict: vi.fn(),
  resolveConflictSchema: {},
  vonHandKonten: vi.fn(),
  vonHandVorlage: vi.fn(),
}));

const firma = { id: "11111111-1111-4111-8111-111111111111", purpose: "geschaeft" };
const privat = { id: "22222222-2222-4222-8222-222222222222", purpose: "privat" };
const eingangPrivat = { transaction: { id: "33333333-3333-4333-8333-333333333331", bankAccountId: privat.id } };
const eingangFirma = { transaction: { id: "33333333-3333-4333-8333-333333333332", bankAccountId: firma.id } };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listAccounts.mockResolvedValue([firma, privat]);
  mocks.loadCompany.mockResolvedValue({ rechtsform: "einzelunternehmen" });
  mocks.umsatzZuordnung.mockResolvedValue({});
});

it("richtet bei allen Konten die Buchungsarten nach dem Konto des Umsatzes", async () => {
  mocks.transactionDetail.mockResolvedValue(eingangPrivat);
  await getBankTransaction({ data: { konto: "alle", umsatz: eingangPrivat.transaction.id } });
  expect(mocks.umsatzZuordnung).toHaveBeenLastCalledWith(eingangPrivat, expect.objectContaining({ purpose: "privat" }), "einzelunternehmen");
});

it("reicht einen Umsatz eines nicht angezeigten Kontos nicht weiter", async () => {
  mocks.transactionDetail.mockResolvedValue(eingangPrivat);
  await getBankTransaction({ data: { konto: firma.id, umsatz: eingangPrivat.transaction.id } });
  expect(mocks.umsatzZuordnung).toHaveBeenLastCalledWith(null, expect.objectContaining({ purpose: "geschaeft" }), "einzelunternehmen");
});

it("reicht einen Umsatz eines fremden Kontos nicht weiter", async () => {
  mocks.listAccounts.mockResolvedValue([firma]);
  mocks.transactionDetail.mockResolvedValue(eingangPrivat);
  await getBankTransaction({ data: { konto: "44444444-4444-4444-8444-444444444444", umsatz: eingangPrivat.transaction.id } });
  expect(mocks.umsatzZuordnung).toHaveBeenLastCalledWith(null, expect.objectContaining({ purpose: "geschaeft" }), "einzelunternehmen");
});

it("zeigt ohne Kontowahl und ohne Standardkonto alle Konten (#3755)", async () => {
  mocks.transactionDetail.mockResolvedValue(eingangPrivat);
  await getBankTransaction({ data: { umsatz: eingangPrivat.transaction.id } });
  expect(mocks.umsatzZuordnung).toHaveBeenLastCalledWith(eingangPrivat, expect.objectContaining({ purpose: "privat" }), "einzelunternehmen");
});

it("richtet ohne Kontowahl mit Standardkonto die Buchungsarten nach dem Konto des Umsatzes (#3755)", async () => {
  mocks.listAccounts.mockResolvedValue([{ ...firma, openByDefault: true }, privat]);
  mocks.transactionDetail.mockResolvedValue(eingangFirma);
  await getBankTransaction({ data: { umsatz: eingangFirma.transaction.id } });
  expect(mocks.umsatzZuordnung).toHaveBeenLastCalledWith(eingangFirma, expect.objectContaining({ purpose: "geschaeft" }), "einzelunternehmen");
  // Ein verlinkter Umsatz eines anderen Kontos bleibt erreichbar
  mocks.transactionDetail.mockResolvedValue(eingangPrivat);
  await getBankTransaction({ data: { umsatz: eingangPrivat.transaction.id } });
  expect(mocks.umsatzZuordnung).toHaveBeenLastCalledWith(eingangPrivat, expect.objectContaining({ purpose: "privat" }), "einzelunternehmen");
});

it("bezieht „alle“ bei nur einem Konto auf dieses", async () => {
  mocks.listAccounts.mockResolvedValue([firma]);
  mocks.transactionDetail.mockResolvedValue(eingangFirma);
  await getBankTransaction({ data: { konto: "alle", umsatz: eingangFirma.transaction.id } });
  expect(mocks.umsatzZuordnung).toHaveBeenLastCalledWith(eingangFirma, expect.objectContaining({ purpose: "geschaeft" }), "einzelunternehmen");
});

it("ohne Umsatz im eigenen Kontobereich bleibt das Detail leer", async () => {
  mocks.transactionDetail.mockResolvedValue(null);
  await getBankTransaction({ data: { konto: "alle", umsatz: "55555555-5555-4555-8555-555555555551" } });
  expect(mocks.umsatzZuordnung).toHaveBeenLastCalledWith(null, expect.objectContaining({ purpose: "geschaeft" }), "einzelunternehmen");
});
