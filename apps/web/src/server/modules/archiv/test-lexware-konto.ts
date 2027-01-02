import { zipSync } from "fflate";

/*
 * Nachgestelltes Konto in Lexware Office für die Tests zum weiteren Lauf (#4516): Public API und dieselben Belege als Sicherung aus
 * der Web-Oberfläche. Antworten nach https://developers.lexware.io/docs/ (Payments, Voucherlist, Vouchers), alle Daten erfunden.
 */
export type Obj = Record<string, unknown>;
export const PDF = new TextEncoder().encode("%PDF-1.4\n% Beleg\n%%EOF\n");
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
export const KEY = "schluessel-1234567890-abcdefghij";
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type State = {
  contacts: Obj[];
  list: Obj[];
  docs: Map<string, Obj>;
  payments: Map<string, Obj>;
  files: Map<string, (accept: string) => Response>;
  calls: string[];
};
const leer = (): State => ({ contacts: [], list: [], docs: new Map(), payments: new Map(), files: new Map(), calls: [] });
export const state: State = leer();
/** Vor den ersten Belegen einer Testdatei: In der CI teilen sich Testdateien einen Worker (`--no-isolate`) und damit dieses Konto */
export const kontoLeeren = () => Object.assign(state, leer());

export const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const path = url.pathname.replace(/^\/v1/, "");
  const accept = new Headers(init?.headers).get("accept") ?? "";
  const last = path.split("/").filter(Boolean).at(-1)!;
  if (path === "/profile") return json({ organizationId: "o", companyName: "Testfirma" });
  if (path === "/articles" || path === "/recurring-templates") return json({ content: [], last: true });
  if (path === "/posting-categories") return json([{ id: "k1", name: "Bürobedarf", type: "outgo" }]);
  if (path === "/contacts") return json({ content: state.contacts, last: true, totalPages: 1 });
  if (path === "/voucherlist") {
    const content = state.list.filter((v) => String(v.archived ?? false) === url.searchParams.get("archived"));
    return json({ content, last: true, totalPages: 1 });
  }
  state.calls.push(path);
  if (path.startsWith("/payments/")) return state.payments.has(last) ? json(state.payments.get(last)) : json({ message: "not found" }, 404);
  if (path.startsWith("/files/")) return state.files.get(last)?.(accept) ?? json({}, 404);
  if (path.endsWith("/file")) return accept.includes("xml") ? json({}, 404) : new Response(PDF, { headers: { "content-type": "application/pdf" } });
  return state.docs.has(last) ? json(state.docs.get(last)) : json({ message: "not found" }, 404);
}) as typeof fetch;

export const listItem = (n: number, voucherType: string, voucherStatus: string, extra: Obj = {}): Obj => ({
  id: id(n),
  voucherType,
  voucherStatus,
  voucherNumber: `B${n}`,
  voucherDate: "2025-03-10T00:00:00.000+01:00",
  createdDate: "2025-03-10T09:00:00.000+01:00",
  updatedDate: "2025-03-10T09:00:00.000+01:00",
  contactName: "Muster GmbH",
  currency: "EUR",
  archived: false,
  ...extra,
});
export const sales = (n: number, extra: Obj = {}): Obj => ({
  id: id(n),
  voucherStatus: "open",
  voucherNumber: `B${n}`,
  voucherDate: "2025-03-10T00:00:00.000+01:00",
  address: { name: "Muster GmbH" },
  lineItems: [],
  totalPrice: { currency: "EUR", totalNetAmount: 1000, totalGrossAmount: 1190, totalTaxAmount: 190 },
  taxAmounts: [{ taxRatePercentage: 19, taxAmount: 190, netAmount: 1000 }],
  taxConditions: { taxType: "net" },
  closingInvoice: false,
  ...extra,
});
export const purchase = (n: number, extra: Obj = {}): Obj => ({
  id: id(n),
  type: "purchaseinvoice",
  voucherStatus: "open",
  voucherNumber: `B${n}`,
  voucherDate: "2025-03-10T00:00:00.000+01:00",
  totalGrossAmount: 119,
  totalTaxAmount: 19,
  taxType: "gross",
  useCollectiveContact: false,
  voucherItems: [{ amount: 119, taxAmount: 19, taxRatePercent: 19, categoryId: "k1" }],
  files: [],
  createdDate: "2025-03-10T09:00:00.000+01:00",
  ...extra,
});
export const open = (amount: number, paymentStatus = "openRevenue"): Obj => ({
  openAmount: amount,
  currency: "EUR",
  paymentStatus,
  voucherStatus: "open",
  paymentItems: [],
});
export const paid = (amount: number, date: string, paymentItemType = "manualPayment"): Obj => ({
  openAmount: 0,
  currency: "EUR",
  paymentStatus: "balanced",
  voucherStatus: "paid",
  paidDate: `${date}T10:00:00.000+01:00`,
  paymentItems: [{ paymentItemType, postingDate: `${date}T00:00:00.000+01:00`, amount, currency: "EUR" }],
});

export const PAID = { voucherStatus: "paid", updatedDate: "2099-01-01T00:00:00.000+01:00", openAmount: 0 };

/** Dieselben Belege als Eintrag der Sicherung (Aufbau wie packages/import/test-fixtures/lexoffice-web) */
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
export function webEntry(n: number, status: string, options: { items?: Obj[]; openAmount?: number; payments?: Obj[] }): Obj {
  const list = {
    entityId: id(n),
    entityType: "bookkeepingvoucher",
    entitySubType: "PurchaseInvoice",
    billingStatus: status,
    identificationNumber: `W${n}`,
    voucherDate: "2025-03-10",
    createdDate: "2025-03-10T09:00:00.000+01:00",
    totalGrossAmount: 119,
    openAmount: options.openAmount ?? 0,
    contactName: "Papier Nord GmbH",
    archived: false,
  };
  const head = {
    voucherId: id(n),
    voucherType: "PurchaseInvoice",
    identificationNumber: `W${n}`,
    voucherDate: "2025-03-10",
    totalGrossAmount: options.items ? 119 : 0,
  };
  const details = {
    ...head,
    billingStatus: status,
    contactName: "Papier Nord GmbH",
    voucherImages: [],
    bookkeepingVoucherItems: options.items ?? [],
    paymentListItems: options.payments ?? [],
  };
  const capsa = {
    ...head,
    organizationId: id(0),
    createdDate: "2025-03-10T09:00:00.000+01:00",
    voucherImages: [],
    contact: null,
    note: null,
    taxType: "net",
    billingState: status,
  };
  return { list, details, capsa, files: [] };
}
export const webItem = {
  taxRate: { percent: 19, calcPercent: 19 },
  amount: 100,
  postingCategory: { postingCategoryId: "k1", name: "Bürobedarf", type: "outgo" },
  correctedPostingCategory: null,
};
export const webZip = (createdAt: string, entries: Obj[]) =>
  zipSync({
    "manifest.json": encode({ format: "haben-lexware-web", version: 3, part: 1, createdAt, vouchers: entries.length, failed: [] }),
    "kontakte.json": encode([]),
    "artikel.json": encode([]),
    ...Object.fromEntries(entries.map((e) => [`belege/${(e.list as Obj).entityId as string}.json`, encode(e)])),
  });
