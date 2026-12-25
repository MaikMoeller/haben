import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

/* Angebot mit berichtigtem Abschlag (#3861): Zeile und Summe der Abschläge nennen, was nach den Korrekturen übrig ist */

const leer = vi.hoisted(() => () => null);
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({}),
  useNavigate: () => () => {},
  Link: ({ children }: { children: string }) => createElement("a", null, children),
}));
vi.mock("@tanstack/react-start", async (original) => ({ ...(await original<object>()), useServerFn: () => () => {} }));
vi.mock("../../../server/functions/quotes.ts", () => ({ copyQuoteFn: leer, decideQuote: leer, invoiceFromQuote: leer, reviseQuoteFn: leer }));
vi.mock("../../../lib/use-action.ts", () => ({ useAction: () => ({ busy: false, notice: null, run: () => {} }) }));
vi.mock("../../../lib/use-bereich.ts", () => ({ useBereichAktiv: () => true }));
vi.mock("./-angebot-kopf.tsx", () => ({ QuoteHead: leer }));
vi.mock("./-auftragsbestaetigungen.tsx", () => ({ OrderConfirmationsCard: leer }));
vi.mock("../../../components/InvoiceAttachments.tsx", () => ({ InvoiceAttachments: leer }));
vi.mock("../../../components/SendMail.tsx", () => ({ SendMailForm: leer }));
vi.mock("../../../components/PdfVorschau.tsx", () => ({ PdfVorschau: leer }));
vi.mock("../../../components/QuoteStatus.tsx", () => ({ QuoteStatus: leer, BillingStatus: leer }));

const { FinalQuote } = await import("./-finales-angebot.tsx");

it("nennt und summiert die Abschläge nach ihren Korrekturen", () => {
  const abschlag = { variant: "abschlag", status: "final", cancelled: false, issueDate: "2026-09-01", gross: 119_000 };
  const quote = {
    id: "q1",
    number: "AN-2026-001",
    issueDate: "2026-08-01",
    validUntil: "2026-12-31",
    currency: "EUR",
    net: 300_000,
    tax: 57_000,
    gross: 357_000,
    decision: "angenommen",
    taxTreatment: "regulaer",
    paymentPlan: [],
    buyer: { name: "Muster GmbH" },
  };
  // 1.190,00 − 238,00 = 952,00 € und ein unberichtigter Abschlag über 1.190,00 €; Entwurf und Storno zählen nicht
  const billing = [
    { ...abschlag, id: "a1", number: "2026-001", rest: 95_200 },
    { ...abschlag, id: "a2", number: "2026-002", rest: 119_000 },
    { ...abschlag, id: "a3", number: null, status: "draft", rest: 0 },
    { ...abschlag, id: "a4", number: "2026-004", cancelled: true, rest: 95_200 },
  ];
  const data = {
    quote,
    billing,
    invoice: null,
    lines: [],
    choices: [],
    plan: null,
    orderConfirmations: [],
    deliveryNotes: [],
    attachments: [],
    mails: [],
    listStatus: "angenommen",
  };
  const html = renderToStaticMarkup(createElement(FinalQuote, { data } as unknown as Parameters<typeof FinalQuote>[0])).replace(/[\u00a0\u202f]/g, " ");
  expect(html).toContain("Abgerechnet in Abschlägen: 2.142,00 € von 3.570,00 €");
  // Nur an der berichtigten Zeile, sonst passte ihr Betrag ohne Erklärung nicht zur Summe
  const text = html.replace(/<[^>]*>/g, "");
  expect(text).toContain("1.190,00 € · nach Korrektur 952,00 €");
  expect(text.match(/nach Korrektur/g)).toHaveLength(1);
});
