import type { KleinunternehmerStand } from "@haben/core";
import { describe, expect, it } from "vitest";
import { editorPayment } from "./invoice-editor-figures.ts";
import type { InvoiceEditorState } from "./use-invoice-editor-state.ts";

/*
 * Review #2851 (Gegenprobe): Der Editor einer Ersatzrechnung ohne eigenen Leistungszeitraum prüft § 19 nach dem Leistungstag
 * des Originals, wie der Server beim Festschreiben (replacementPerformanceDate, Abschn. 19.7 Abs. 1 Satz 1 UStAE).
 * Kleinunternehmer bis 31.12.2025, Regelbesteuerung ab 01.01.2026; Original über eine Leistung vom 15.12.2025.
 */
const stand: KleinunternehmerStand = {
  aenderungen: [
    { date: "2025-03-01", value: true },
    { date: "2026-01-01", value: false, ab: true },
  ],
  aktuell: false,
};

function state(over: Partial<Record<string, unknown>>): InvoiceEditorState {
  return {
    correctionBasis: null,
    discountText: "",
    editable: true,
    exemptionReason: "",
    kind: "rechnung",
    issueDate: "2026-02-10",
    kleinunternehmer: false,
    kleinunternehmerStand: stand,
    paidOn: "",
    paidVia: "",
    paymentMethod: "ueberweisung",
    planRows: [],
    quote: false,
    replaces: null,
    serviceFrom: "",
    serviceTo: "",
    skontoRows: [],
    taxDetails: { exemption: null, ancillary: null, foreignPlace: null, assetDisposal: false },
    taxTreatment: "kleinunternehmer",
    ...over,
  } as unknown as InvoiceEditorState;
}

const lines = { parsed: [], deductionPreview: [], grossPrices: false, foreign: false } as unknown as Parameters<typeof editorPayment>[1];

describe("Editor: § 19 nach dem Wechsel beim Rechnungsaustausch (#2014, Review #2851)", () => {
  it("Ersatz ohne eigenen Leistungszeitraum: Leistungstag des Originals aus der Kleinunternehmerzeit, kein Fehler", () => {
    const figures = editorPayment(state({ replaces: { id: "x", number: "RE-1", leistungstag: "2025-12-15" } }), lines, 14, true);
    expect(figures.kleinunternehmerAmLeistungstag).toBe(true);
    expect(figures.taxIssues).toEqual([]);
  });

  it("ohne Original zählt das Rechnungsdatum nach dem Wechsel: § 19 mit Fehler", () => {
    const figures = editorPayment(state({}), lines, 14, true);
    expect(figures.kleinunternehmerAmLeistungstag).toBe(false);
    expect(figures.taxIssues[0]).toContain("Jahr vor Beginn der Regelbesteuerung");
  });

  it("Angebot: kein Leistungstag, Prüfung wie bisher nach dem Stand heute", () => {
    const figures = editorPayment(state({ kind: "angebot", quote: true }), lines, 14, true);
    expect(figures.kleinunternehmerAmLeistungstag).toBeUndefined();
  });
});

/*
 * #2938: Regelbesteuert bis 17.12.2026, Kleinunternehmer ab 18.12.2026 (gilt für das ganze Jahr 2026, § 19 Abs. 1 UStG).
 * Eine Leistung aus 2025 bleibt regelbesteuert (Abschn. 19.7 Abs. 5 Satz 1 UStAE), eine aus 2026 fällt unter § 19.
 */
describe("Editor: Leistung vor dem Wechsel zum Kleinunternehmer (#2938)", () => {
  const zumKu: KleinunternehmerStand = {
    aenderungen: [
      { date: "2025-03-01", value: false },
      { date: "2026-12-18", value: true },
    ],
    aktuell: true,
  };
  const ku = (over: Partial<Record<string, unknown>>) =>
    editorPayment(state({ kleinunternehmer: true, kleinunternehmerStand: zumKu, issueDate: "2026-12-20", ...over }), lines, 14, true);

  it("Leistung im Dezember davor: Regulär ohne Fehler, § 19 mit Fehler", () => {
    const regulaer = ku({ taxTreatment: "regulaer", serviceFrom: "2025-12-01", serviceTo: "2025-12-15" });
    expect(regulaer.kleinunternehmerAmLeistungstag).toBe(false);
    expect(regulaer.taxIssues).toEqual([]);
    expect(ku({ serviceFrom: "2025-12-01", serviceTo: "2025-12-15" }).taxIssues[0]).toContain("vor deinem Wechsel zum Kleinunternehmer");
  });

  it("Leistung im Jahr des Wechsels, auch vor dem Tag des Umstellens, und ohne Leistungszeitraum: § 19", () => {
    for (const leistung of [{ serviceTo: "2026-03-10" }, {}]) {
      expect(ku(leistung).kleinunternehmerAmLeistungstag).toBe(true);
      expect(ku(leistung).taxIssues).toEqual([]);
      expect(ku({ ...leistung, taxTreatment: "regulaer" }).taxIssues[0]).toContain("Als Kleinunternehmer");
    }
  });

  it("Ersatz ohne eigenen Leistungszeitraum: Leistungstag des Originals aus der Zeit davor", () => {
    const figures = ku({ taxTreatment: "regulaer", replaces: { id: "x", number: "RE-1", leistungstag: "2025-12-15" } });
    expect(figures.kleinunternehmerAmLeistungstag).toBe(false);
    expect(figures.taxIssues).toEqual([]);
  });
});
