import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

/* Entwurf einer Schlussrechnung mit veraltetem Abzug (#3861): Die Seite reicht den Stand an den Editor weiter */

const seite = vi.hoisted(() => ({ loader: null as unknown, entwurf: null as null | Record<string, unknown> }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (options: object) => ({ ...options, useLoaderData: () => seite.loader }) }));
vi.mock("../../../server/functions/invoices.ts", () => ({ getInvoiceDetail: async () => null }));
vi.mock("../../../lib/use-action.ts", () => ({ useAction: () => ({}) }));
vi.mock("../../../components/InvoiceAttachments.tsx", () => ({ InvoiceAttachments: () => null }));
vi.mock("../../../components/InvoiceServiceEntries.tsx", () => ({ InvoiceServiceEntries: () => null }));
vi.mock("./-rechnung-festgeschrieben.tsx", () => ({ FinalInvoice: () => null }));
vi.mock("../../../components/InvoiceEditor.tsx", () => ({
  InvoiceEditor: (props: { entwurf: Record<string, unknown> }) => {
    seite.entwurf = props.entwurf;
    return null;
  },
}));

const { Route } = await import("./$id.tsx");

it("gibt dem Editor weiter, dass der Abzug veraltet ist", () => {
  const invoice = { id: "s1", status: "draft", kind: "rechnung", variant: "schluss", currency: "EUR", updatedAt: new Date("2026-10-05T10:00:00Z"), skonto: [] };
  seite.loader = {
    invoice,
    lines: [],
    attachments: [],
    serviceEntries: [],
    recharges: [],
    kontext: { abschlaege: [] },
    version: "1",
    issues: [],
    abzugVeraltet: true,
  };
  renderToStaticMarkup(createElement((Route as unknown as { component: () => null }).component));
  expect(seite.entwurf).toMatchObject({ id: "s1", abzugVeraltet: true });
});
