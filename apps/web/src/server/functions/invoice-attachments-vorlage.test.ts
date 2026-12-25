import { expect, it, vi } from "vitest";
import { RecurringError } from "../modules/rechnungen/recurring-error.ts";
import { removeInvoiceAttachmentFn, uploadInvoiceAttachments } from "./invoice-attachments.ts";

const { always, once, remove } = vi.hoisted(() => ({ always: vi.fn(), once: vi.fn(), remove: vi.fn() }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const chain = { middleware: () => chain, validator: () => chain, handler: (fn: unknown) => fn };
    return chain;
  },
}));
vi.mock("../middleware.ts", () => ({ authMiddleware: {}, verkaufMiddleware: {} }));
vi.mock("../modules/belege/index.ts", () => ({ MAX_DOCUMENT_SIZE: 1_000_000 }));
vi.mock("../modules/rechnungen/index.ts", async () => {
  class Other extends Error {}
  const unused = vi.fn();
  return {
    ...(await import("../modules/rechnungen/recurring-error.ts")),
    InvoiceError: Other,
    QuoteError: Other,
    MAX_INVOICE_ATTACHMENTS: 10,
    addRecurringAttachment: always,
    addNextInvoiceAttachment: once,
    addQuoteAttachment: unused,
    addQuoteDefaultAttachment: unused,
    attachDeliveryNoteToInvoice: unused,
    deliveryNotesForInvoice: unused,
    listQuoteDefaultAttachments: unused,
    removeInvoiceAttachment: unused,
    removeQuoteAttachment: unused,
    removeQuoteDefaultAttachment: unused,
    removeRecurringAttachment: remove,
    uploadInvoiceAttachment: unused,
  };
});

/* Hochladen an der Vorlage einer wiederkehrenden Rechnung (#2165): Ein Fehler steht an seiner Datei, die anderen laufen durch */

it.each([
  ["vorlage", always, once],
  ["vorlage-naechste", once, always],
] as const)("%s: Fehler an einer Datei, die nächste wird angehängt", async (kind, used, other) => {
  vi.clearAllMocks();
  used.mockRejectedValueOnce(new RecurringError("bild.png: kein PDF.")).mockResolvedValueOnce({ id: "neu", duplicate: false });
  const files = ["bild.png", "Nachweis.pdf"].map((name) => new File(["x"], name));
  const upload = uploadInvoiceAttachments as unknown as (input: unknown) => Promise<{ results: unknown[] }>;
  const { results } = await upload({ data: { kind, ownerId: "vorlage-1", files }, context: { user: { id: "inhaber" } } });
  expect(results).toEqual([
    { filename: "bild.png", error: "bild.png: kein PDF." },
    { filename: "Nachweis.pdf", id: "neu", duplicate: false },
  ]);
  expect(used).toHaveBeenLastCalledWith("inhaber", "vorlage-1", expect.objectContaining({ filename: "Nachweis.pdf" }), undefined);
  expect(other).not.toHaveBeenCalled();
});

it.each(["vorlage", "vorlage-naechste"])("%s: „vertrieb“ hängt nichts an und entfernt nichts, Vorlagen ändert der Inhaber (#607)", async (kind) => {
  vi.clearAllMocks();
  const context = { user: { id: "vertrieb-user", role: "vertrieb" } };
  const aufruf = (fn: unknown, data: object) => (fn as (input: unknown) => Promise<unknown>)({ data: { kind, ownerId: "vorlage-1", ...data }, context });
  await expect(aufruf(uploadInvoiceAttachments, { files: [new File(["x"], "fremd.pdf")] })).rejects.toThrow("Anhänge an Vorlagen ändert der Inhaber.");
  await expect(aufruf(removeInvoiceAttachmentFn, { id: "agb" })).rejects.toThrow("Anhänge an Vorlagen ändert der Inhaber.");
  for (const aktion of [always, once, remove]) expect(aktion).not.toHaveBeenCalled();
});
