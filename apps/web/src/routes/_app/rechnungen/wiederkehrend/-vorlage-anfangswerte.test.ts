import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ data: {} as Record<string, unknown>, initial: null as Record<string, unknown> | null }));
vi.mock("../../../../server/functions/recurring.ts", () => ({
  checkOffRecurringKuendigung: null,
  getRecurringDetail: null,
  removeRecurring: null,
  reopenRecurringKuendigung: null,
  saveRecurring: null,
}));
// Das Formular selbst prüft RecurringVorschau.test.ts; hier zählt, was die Seite ihm aus der gespeicherten Vorlage gibt
vi.mock("../../../../components/RecurringForm.tsx", () => ({
  RECURRING_FORM_ID: "recurring-form",
  RecurringForm: (props: { initial: Record<string, unknown> }) => {
    state.initial = props.initial;
    return null;
  },
}));
vi.mock("../../../../components/DocumentPreview.tsx", () => ({ useDocumentPreview: () => ({}) }));
vi.mock("../../../../components/PreviewButton.tsx", () => ({ PreviewButton: () => null }));
vi.mock("../../../../lib/use-action.ts", () => ({ useAction: () => ({ busy: false, notice: null, run: async () => true }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options, useLoaderData: () => state.data }),
  useNavigate: () => async () => undefined,
  useRouter: () => ({ invalidate: async () => undefined }),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));

import { Route } from "./$id.tsx";

it("gibt dem Formular den gespeicherten Ankertag, auch wenn der Termin auf das Monatsende gekürzt ist (#4581)", () => {
  const recurring = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Wartung",
    active: false,
    lastError: null,
    lastRunAt: null,
    lines: [],
    recurrence: "P1M",
    nextDate: "2027-02-28",
    anchorDay: 31,
    endDate: null,
    servicePeriod: "ab",
    updatedAt: new Date("2027-02-01T00:00:00Z"),
    minTermEnd: null,
    renewalMonths: null,
    noticePeriod: null,
  };
  state.data = { recurring, invoices: [], attachments: [], defaults: { kleinunternehmer: false }, sevdesk: null, fastbill: null, moco: null };
  renderToStaticMarkup(createElement((Route as unknown as { options: { component: ComponentType } }).options.component));
  expect(state.initial).toMatchObject({ nextDate: "2027-02-28", anchorDay: 31, servicePeriod: "ab" });
});
