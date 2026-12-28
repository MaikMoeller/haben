import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ data: {} as Record<string, unknown>, beginn: 1 }));
vi.mock("../../../server/functions/assets.ts", () => ({ updateAssetFn: null, deleteAssetFn: null, getAssetDetail: null }));
vi.mock("../../../server/functions/kostenstellen.ts", () => ({ getCostCenters: null }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useLoaderData: () => state.data,
    useRouteContext: () => ({ rechtsform: "einzelunternehmen", wirtschaftsjahrBeginn: state.beginn }),
  }),
  useNavigate: () => () => undefined,
  useRouter: () => ({ invalidate: async () => undefined }),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));
import { Route } from "./$id.tsx";

const vertippt = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Vertippte Werkbank",
  kind: "sonstiges",
  method: "linear",
  account: "0490",
  acquisitionDate: "9999-09-01",
  cost: 90_000,
  usefulLifeMonths: 60,
  degressiveRate: null,
  linearFromYear: null,
  memoValue: false,
  openingDate: "9999-09-01",
  openingBookValue: 90_000,
  openingEntryId: null,
  documentId: null,
  kost1Id: null,
  kost2Id: null,
  disposalDate: null as string | null,
  disposalWithdrawal: null,
  privateUse: null,
  specialDepreciation: [],
  additions: [],
  note: "",
};

describe("Seite einer Anlage", () => {
  it.each([1, 7])("öffnet auch mit dem Jahr 9999, damit sie sich berichtigen und löschen lässt (#3804), Wirtschaftsjahr ab Monat %i", (beginn) => {
    state.beginn = beginn;
    state.data = {
      asset: vertippt,
      schedule: [],
      bookedYears: [],
      privateUseDate: null,
      documentInputVat: null,
      kleinunternehmer: false,
      costCenters: [],
    };
    const html = renderToStaticMarkup(createElement((Route as unknown as { options: { component: ComponentType } }).options.component));
    expect(html).toContain("Vertippte Werkbank");
    expect(html).toContain("Löschen");
    expect(html).toContain('value="01.09.9999"');
  });
});
