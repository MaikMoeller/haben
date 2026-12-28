import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrivateUseOverview } from "../../server/modules/fahrtenbuch/index.ts";

/* Privatanteil buchen (#1092): was der Dialog an den Server schickt, ohne Browser. Alle Angaben sind erfunden. */

const server = vi.hoisted(() => ({ preview: vi.fn(), book: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("../../server/functions/fahrtenbuch.ts", () => ({ previewPrivateUseFn: server.preview, bookPrivateUseFn: server.book }));

type Rueckfrage = { title: string; onConfirm: () => void };
const gezeigt = vi.hoisted(() => ({ form: null as unknown, rueckfrage: null as unknown }));
vi.mock("../../components/FormDialog.tsx", () => ({
  FormDialog: ({ children }: { children: unknown }) => {
    gezeigt.form = children;
    return null;
  },
}));
vi.mock("../../components/ConfirmDialog.tsx", () => ({
  ConfirmDialog: (props: unknown) => {
    gezeigt.rueckfrage = props;
    return null;
  },
}));

import { PrivatanteilDialog } from "./-fahrtenbuch-privatanteil-dialog.tsx";

const overview: PrivateUseOverview = {
  ...{ year: 2026, postings: [], periods: [3, 45], problem: null, withVat: true },
  ...{ hasAsset: false, hasReference: false, inputVat: null, gbrPartners: null },
};
const posting = { withdrawal: 20_000, vatBase: 20_000, vat: 3_800 };
const plan = {
  ...{ date: "2026-03-31", km: { business: 800, total: 1_000, unrecorded: 0, commute: 0 }, coverage: { startsLate: null, endsEarly: null } },
  ...{ depreciation: 0, acquisition: 0, use: posting, booked: null, posting, lines: [], reported: false },
};

describe("PrivatanteilDialog", () => {
  const onDone = vi.fn(async () => {});
  let zeige: (id: string, year: number) => Promise<void>;

  beforeEach(() => {
    const document = { activeElement: null, body: null, addEventListener: () => {}, removeEventListener: () => {} };
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", { event: undefined, document, addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    server.preview.mockReset().mockResolvedValue(plan);
    server.book.mockReset().mockResolvedValue({ id: "b1" });
    const container = { nodeType: 1, nodeName: "DIV", tagName: "DIV", addEventListener: () => {}, ownerDocument: { addEventListener: () => {} } };
    const root = createRoot(container as unknown as HTMLElement);
    zeige = (id, year) => {
      const fahrzeug = { id, name: `Fahrzeug ${id}` } as Parameters<typeof PrivatanteilDialog>[0]["fahrzeug"];
      gezeigt.rueckfrage = null;
      return act(async () => root.render(createElement(PrivatanteilDialog, { fahrzeug, overview: { ...overview, year }, onClose: () => {}, onDone })));
    };
  });

  afterEach(() => vi.unstubAllGlobals());

  const form = () => gezeigt.form as ReactElement<{ onSubmit: (e: unknown) => void; children: ReactElement<{ children: ReactElement }>[] }>;
  const rueckfrage = () => gezeigt.rueckfrage as Rueckfrage | null;
  async function berechnen() {
    const felder = form().props.children[0]!.props.children as ReactElement<{ aendern: (neu: object) => void }>;
    await act(async () => felder.props.aendern({ note: "Kontenliste", costs: { runningWithVat: "1.000" } }));
    await act(async () => form().props.onSubmit({ preventDefault: () => {} }));
  }

  it("schickt beim Buchen mit, was die Rückfrage gezeigt hat", async () => {
    await zeige("1", 2026);
    await berechnen();
    await act(async () => rueckfrage()!.onConfirm());
    expect(server.book).toHaveBeenCalledWith({ data: expect.objectContaining({ vehicleId: "1", year: 2026, month: 3, note: "Kontenliste", shown: posting }) });
    expect(onDone).toHaveBeenCalledWith("Privatanteil für März 2026 gebucht.");
  });

  it("verwirft die Rückfrage, wenn dahinter Fahrzeug oder Jahr wechseln, etwa mit „Zurück“ im Browser", async () => {
    for (const [id, year] of [
      ["2", 2026],
      ["1", 2025],
    ] as const) {
      await zeige("1", 2026);
      await berechnen();
      expect(rueckfrage()?.title).toBe("Privatanteil für Fahrzeug 1 buchen?");
      await zeige(id, year);
      expect(rueckfrage()).toBeNull();
    }
  });
});
