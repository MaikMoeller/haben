import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { referenzWerte } from "../lib/referenzen.ts";
import { INVOICE_PREVIEW } from "../lib/vorschau.ts";
import type { RecurringPreviewInput } from "../server/modules/rechnungen/index.ts";
import type { DocumentPreview } from "./DocumentPreview.tsx";

/* Vorschau der nächsten Rechnung neben dem Formular der Vorlage (#3829): was das Formular an das Blatt gibt */

const blatt = vi.hoisted(() => ({ props: [] as { label: string; input: unknown }[] }));

vi.mock("../server/functions/contacts.ts", () => ({ getContactDetail: vi.fn(), saveContact: vi.fn() }));
vi.mock("../server/functions/bankverbindungen.ts", () => ({ getBankverbindungAuswahl: vi.fn() }));
vi.mock("../server/functions/company.ts", () => ({ getKontaktVorgaben: vi.fn() }));
vi.mock("../server/functions/markenprofile.ts", () => ({ getMarkenprofilAuswahl: vi.fn() }));
vi.mock("../server/functions/recurring.ts", () => ({ renderRecurringPreview: vi.fn() }));
vi.mock("./InvoiceAttachments.tsx", () => ({ InvoiceAttachments: () => null }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => {} }), Link: () => null }));
// Ziehen und Ablegen (dnd-kit) läuft nicht im Rendern ohne DOM
vi.mock("./LineRows.tsx", () => ({ LineRows: () => null }));
vi.mock("./RenderedSheet.tsx", () => ({
  RenderedSheet: (props: { label: string; input: unknown }) => {
    blatt.props.push(props);
    return createElement("div", { "data-blatt": props.label });
  },
}));

const { RecurringForm } = await import("./RecurringForm.tsx");
type Werte = Parameters<typeof RecurringForm>[0]["initial"];

const vorlage = (patch: Partial<Werte> = {}): Werte => ({
  ...{ name: "Wartungsvertrag", active: true, contactId: "", format: "zugferd", paymentTermDays: 14, intro: "Leistung {zeitraum}", note: "" },
  ...{ propertyRetention: false, groupedNumbering: false, taxTreatment: "regulaer", taxDetails: null, exemptionReason: "", priceMode: "netto" },
  lines: [{ description: "Wartung {monat}", detail: "", quantity: 1000, unit: "Std.", unitPrice: 20_000, taxRate: 1900 }],
  ...{ recurrence: "P1M", nextDate: "2026-12-31", anchorDay: 31, endDate: null, servicePeriod: "laufend", mode: "entwurf" },
  ...{ sendByMail: false, paymentMethod: "ueberweisung", letterheadProfileId: null, contactPersonId: null },
  ...referenzWerte({}),
  laufzeit: { minTermEnd: null, renewalMonths: null, noticePeriod: null },
  ...patch,
});

/** Nur was `PreviewLayout` liest */
const vorschau = (pinned: boolean) =>
  ({
    ...{ config: INVOICE_PREVIEW, layoutRef: { current: null }, paneFocusRef: { current: null } },
    ...{ pinned, canPin: true, overlayOpen: false, paneMotion: null },
  }) as unknown as DocumentPreview;

const formular = (initial: Werte, pinned = true) =>
  renderToStaticMarkup(
    createElement(RecurringForm, {
      ...{ initial, contactPersons: [], articles: [], contacts: [], kostenstellen: [], kleinunternehmer: false, busy: false },
      ...{ run: async () => true, preview: vorschau(pinned), onSubmit: async () => undefined },
    }),
  );

beforeEach(() => {
  blatt.props.length = 0;
});

describe("Vorschau in der Vorlage", () => {
  it("setzt das Blatt der nächsten Rechnung schon ohne Kunden, mit den Platzhaltern für den Server", () => {
    expect(formular(vorlage())).toContain('data-blatt="Vorschau der nächsten Rechnung"');
    const input = blatt.props.at(-1)!.input as RecurringPreviewInput;
    expect(input).toMatchObject({ contactId: null, nextDate: "2026-12-31", recurrence: "P1M", servicePeriod: "laufend", paymentTermDays: 14 });
    expect(input.lines.map((line) => line.description)).toEqual(["Wartung {monat}"]);
  });

  it("nennt ab Rechnungsdatum denselben Zeitraum wie der Lauf, wenn der Termin auf das Monatsende gekürzt ist (#4581)", () => {
    const gekuerzt = { nextDate: "2027-02-28", servicePeriod: "ab" } as const;
    expect(formular(vorlage({ ...gekuerzt, anchorDay: 31 }))).toContain("Leistungszeitraum 28.02.2027 – 30.03.2027");
    expect(blatt.props.at(-1)!.input).toMatchObject({ anchorDay: 31 });
    // Nach Wochen zählt der Tag des Termins, wie beim Speichern
    formular(vorlage({ ...gekuerzt, recurrence: "P2W", anchorDay: 31 }));
    expect(blatt.props.at(-1)!.input).toMatchObject({ anchorDay: 28 });
  });

  it("nennt bis zum Vortag denselben Zeitraum wie der Lauf, wenn der Termin auf das Monatsende gekürzt ist (#4633)", () => {
    const gekuerzt = vorlage({ nextDate: "2027-02-28", anchorDay: 31, servicePeriod: "vortag" });
    expect(formular(gekuerzt)).toContain("Leistungszeitraum 31.01.2027 – 27.02.2027");
  });

  it("setzt ausgeblendet kein Blatt", () => {
    expect(formular(vorlage(), false)).not.toContain("data-blatt");
    expect(blatt.props).toEqual([]);
  });

  it.each([
    ["Termin", { nextDate: "" }],
    ["Intervall", { recurrence: "P0M" }],
    ["Zahlungsziel", { paymentTermDays: 121 }],
    ["Ende", { endDate: "0000-01-01" }],
  ])("sagt ohne gültigen Wert für %s, was fehlt, statt ein falsches Blatt zu setzen", (_feld, patch) => {
    const html = formular(vorlage(patch));
    expect(html).toContain("Das Blatt erscheint, sobald Termine, Intervall und Zahlungsziel stimmen.");
    expect(blatt.props).toEqual([]);
  });

  // Nach dem letzten Termin steht „Nächste Rechnung am“ hinter dem Ende (recurring-schedule.ts): kein Eingabefehler
  it("sagt bei einer beendeten Vorlage, dass keine Rechnung mehr entsteht, auch ohne die Karte „Nächste Rechnung“", () => {
    const html = formular(vorlage({ endDate: "2026-12-30" }));
    expect(html).toContain("Nach dem 30.12.2026 entsteht keine Rechnung mehr.");
    expect(html).not.toContain("Das Blatt erscheint, sobald");
    expect(html).not.toContain('aria-label="Nächste Rechnung"');
    expect(blatt.props).toEqual([]);
  });

  it("setzt am Tag von „Letzte Rechnung bis“ noch das Blatt, denn der Lauf legt die Rechnung noch an", () => {
    const html = formular(vorlage({ endDate: "2026-12-31" }));
    expect(html).toContain("data-blatt");
    expect(html).not.toContain("entsteht keine Rechnung mehr");
  });

  it("nennt über dem Blatt den Termin, solange er stimmt", () => {
    expect(formular(vorlage())).toContain("Rechnung am 31.12.2026");
    expect(formular(vorlage({ nextDate: "" }))).toMatch(/>Nächste Rechnung</);
  });

  it("nennt die Karte „Nächste Rechnung“ nicht mehr „Vorschau“, damit es nur eine gibt", () => {
    const html = formular(vorlage());
    expect(html).toContain('<section class="card stack" aria-label="Nächste Rechnung">');
    expect(html.match(/aria-label="Vorschau"/g)).toHaveLength(1);
  });
});
