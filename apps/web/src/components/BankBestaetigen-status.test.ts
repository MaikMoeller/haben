import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({}) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => () => {} }));
vi.mock("../server/functions/bank-bestaetigen.ts", () => ({ confirmProposalsFn: {} }));
vi.mock("../lib/use-action.ts", () => ({ useAction: () => ({}) }));
vi.mock("../lib/use-tastenkuerzel.ts", () => ({ useTastenkuerzel: () => {} }));
vi.mock("./Icon.tsx", () => ({ Icon: () => null }));
vi.mock("./NoticeBanner.tsx", () => ({ NoticeBanner: () => null }));
vi.mock("./ConfirmDialog.tsx", () => ({ INPUT_SELECTOR: "input", isDialogOpen: () => false }));

const { UmsatzStatus } = await import("./BankBestaetigen.tsx");

const text = (markup: string) => markup.replace(/<[^>]+>/g, "");
const regel = { id: "r1", beschreibung: "Verwendungszweck enthält „WAREHOUSE_DAMAGE“" };

describe("Regel in der Umsatzliste (#4497)", () => {
  it("zeigt bei einem nicht bestätigbaren Regelvorschlag „Regel“ mit dem Ziel darunter", () => {
    const markup = renderToStaticMarkup(
      createElement(UmsatzStatus, {
        tx: {
          hint: "vorschlag",
          open: 1250,
          amount: 1250,
          suggestion: null,
          bestaetigung: null,
          automatisch: false,
          buchungsart: "Nicht steuerbare Einnahme",
          regel,
        },
      }),
    );
    expect(text(markup)).toContain("Regel");
    expect(text(markup)).toContain("Nicht steuerbare Einnahme");
  });

  it("nennt bei einem bestätigbaren Regelvorschlag das Ziel und die Herkunft „Regel“", () => {
    const markup = renderToStaticMarkup(
      createElement(UmsatzStatus, {
        tx: {
          hint: "vorschlag",
          open: 1250,
          amount: 1250,
          suggestion: null,
          bestaetigung: { text: "Nicht steuerbare Einnahme" },
          automatisch: false,
          buchungsart: "Nicht steuerbare Einnahme",
          regel,
        },
      }),
    );
    expect(text(markup)).toContain("Regel: Nicht steuerbare Einnahme");
    expect(markup).toContain('class="badge"');
  });

  it("nennt unter einem Regelvorschlag die Kostenstellen, die das Bestätigen mitbucht (#4522)", () => {
    const markup = renderToStaticMarkup(
      createElement(UmsatzStatus, {
        tx: {
          hint: "vorschlag",
          open: 1250,
          amount: 1250,
          suggestion: null,
          bestaetigung: { text: "Nicht steuerbare Einnahme", kosten: "KOST1 200 · KOST2 P2" },
          automatisch: false,
          regel,
        },
      }),
    );
    expect(markup.replace(/\u00a0/g, " ")).toContain('<span class="status-detail">KOST1 200 · KOST2 P2</span>');
    expect(markup).toContain('class="badge"');
  });
});
