import { act, createElement, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invalidate: vi.fn<(...args: unknown[]) => Promise<void>>(),
  loadUser: vi.fn<() => Promise<{ user: { id: string } | null }>>(),
  send: vi.fn<() => Promise<{ ok: boolean; error?: string; unresolved?: boolean }>>(),
  plan: vi.fn<() => Promise<void>>(),
}));

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: mocks.invalidate }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("../server/functions/setup.ts", () => ({ getAuthState: mocks.loadUser }));
vi.mock("../server/functions/invoice-mail.ts", () => ({
  getMailDraft: vi.fn(),
  getScheduleDraft: vi.fn(),
  sendDocumentMail: mocks.send,
  planDocumentMail: mocks.plan,
}));
vi.mock("../server/functions/invoice-attachments.ts", () => ({ uploadInvoiceAttachments: vi.fn() }));

const { KopieWahl, useMailSubmit } = await import("./SendMail.tsx");

const auswahl = (copyPossible: boolean) =>
  renderToStaticMarkup(
    createElement(KopieWahl, {
      ansprechpartnerEmail: "mara@nordwerk.example",
      ansprechpartnerCopy: true,
      onAnsprechpartnerCopy: () => {},
      copyPossible,
      copyToMe: true,
      onCopyToMe: () => {},
    }),
  );

describe("Kopien beim Versand per E-Mail", () => {
  it("bietet die Blindkopie nur mit einer Adresse dafür an (#2758)", () => {
    expect(auswahl(true)).toContain("Blindkopie an mich");
    expect(auswahl(false)).not.toContain("Blindkopie an mich");
    expect(auswahl(false)).toContain("Kopie an mara@nordwerk.example");
  });
});

let stand: ReturnType<typeof useMailSubmit>;
type SubmitState = Parameters<typeof useMailSubmit>[2];
function Probe({ state }: { state: SubmitState }) {
  stand = useMailSubmit("angebot", "a-1", state, null, () => {});
  return null;
}

const container = {
  nodeType: 1,
  nodeName: "DIV",
  tagName: "DIV",
  namespaceURI: "http://www.w3.org/1999/xhtml",
  addEventListener: () => {},
  removeEventListener: () => {},
  ownerDocument: { addEventListener: () => {}, removeEventListener: () => {} },
} as unknown as HTMLElement;

const formState = (): SubmitState =>
  ({
    draft: null,
    schedule: null,
    sendTime: null,
    loadError: null,
    to: "einkauf@nordwerk.example",
    subject: "Angebot 2026-001",
    body: "Anbei das Angebot.",
    copyToMe: false,
    ansprechpartnerCopy: false,
    prepareAttachmentIds: async () => ({ ids: [], error: null }),
  }) as unknown as SubmitState;

const submitEvent = () => ({ preventDefault: () => {} }) as unknown as FormEvent;

describe("useMailSubmit bei fehlgeschlagenem Versand", () => {
  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const doc = { activeElement: null, body: {}, addEventListener: () => {}, removeEventListener: () => {} };
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", { event: undefined, document: doc, addEventListener: () => {}, removeEventListener: () => {} });
  });

  beforeEach(() => {
    mocks.invalidate.mockReset();
    mocks.loadUser.mockReset();
    mocks.send.mockReset();
    mocks.plan.mockReset();
  });

  it("wartet bei einem Versandfehler auf router.invalidate({ sync: true }), bevor busy endet und submitError erscheint", async () => {
    let fertig!: () => void;
    const neuladen = new Promise<void>((resolve) => {
      fertig = resolve;
    });
    mocks.send.mockResolvedValue({ ok: false, error: "Postfach voll" });
    mocks.loadUser.mockResolvedValue({ user: { id: "u-1" } });
    mocks.invalidate.mockReturnValue(neuladen);

    const root = createRoot(container);
    await act(async () => root.render(createElement(Probe, { state: formState() })));

    let lauf!: Promise<void>;
    await act(async () => {
      lauf = stand.onSubmit(submitEvent());
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.invalidate).toHaveBeenCalledWith({ sync: true });
    expect(stand.busy).toBe(true);
    expect(stand.error).toBeNull();

    await act(async () => {
      fertig();
      await lauf;
    });

    expect(stand.busy).toBe(false);
    expect(stand.error).toBe("Nicht gesendet: Postfach voll");
    await act(async () => root.unmount());
  });

  it("zeigt den Versandfehler auch dann und hebt busy auf, wenn loadUser oder invalidate offline fehlschlagen", async () => {
    mocks.send.mockResolvedValue({ ok: false, error: "Postfach voll" });
    mocks.loadUser.mockRejectedValue(new Error("offline"));

    const root = createRoot(container);
    await act(async () => root.render(createElement(Probe, { state: formState() })));
    await act(async () => stand.onSubmit(submitEvent()));

    expect(mocks.invalidate).not.toHaveBeenCalled();
    expect(stand.busy).toBe(false);
    expect(stand.error).toBe("Nicht gesendet: Postfach voll");

    mocks.loadUser.mockResolvedValue({ user: { id: "u-1" } });
    mocks.invalidate.mockRejectedValue(new Error("offline"));

    await act(async () => stand.onSubmit(submitEvent()));

    expect(mocks.invalidate).toHaveBeenCalledWith({ sync: true });
    expect(stand.busy).toBe(false);
    expect(stand.error).toBe("Nicht gesendet: Postfach voll");
    await act(async () => root.unmount());
  });
});
