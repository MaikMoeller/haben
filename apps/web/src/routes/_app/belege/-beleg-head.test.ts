import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { type BelegHeadState, BelegActionBar, BelegHead, belegMenuItems } from "./-beleg-head.tsx";
import type { Detail } from "./-beleg-vorschau.tsx";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: { children?: ReactNode; to: string }) => createElement("a", { href: to, ...rest }, children),
  useNavigate: () => async () => {},
  useRouteContext: () => ({ ausgeblendet: [] }),
}));

/*
 * „Als Vorlage anlegen“ (#3298) im Menü `⋯` des Belegs: nur bei offenem Original mit dem Hinweis „angekündigter Abschlag“
 * oder „Laut KI kein Beleg“ und ohne Vorlage mit derselben Datei. Der Punkt führt auf `/dauerbelege/neu?beleg=<id>`.
 */
describe("Beleg-Menü: Als Vorlage anlegen (#3298)", () => {
  const belegId = "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e";

  function angaben(override: { document?: Record<string, unknown>; rest?: Record<string, unknown> } = {}) {
    return {
      document: {
        id: belegId,
        status: "neu",
        recurringDocumentId: null,
        abgelegtAm: null,
        extractionStatus: "fertig",
        mimeType: "application/pdf",
        ...override.document,
      },
      zustand: "neu",
      inVorlage: false,
      angekuendigterAbschlag: true,
      vorlagen: [],
      anlagen: [],
      aiAvailable: true,
      cancellation: null,
      keinBeleg: false,
      kursMonat: null,
      navigation: { position: 0 },
      ...override.rest,
    } as unknown as Detail;
  }

  function kopf(inhaber = true): BelegHeadState {
    return { inhaber, dirty: false, busy: false, api: { current: null }, duplizieren: { busy: false, waehlen: () => {} } } as unknown as BelegHeadState;
  }

  const punkte = (data: Detail, head = kopf()) => belegMenuItems(data, head, vi.fn(), vi.fn());

  it("zeigt den Punkt am offenen Original mit Hinweis und ohne Vorlage", () => {
    const eintrag = punkte(angaben()).find((i) => i.label === "Als Vorlage anlegen");
    expect(eintrag).toBeDefined();
    expect(eintrag).toMatchObject({ key: "vorlage", disabled: false });
  });

  it("führt auf das Dauerbeleg-Formular mit der Beleg-Kennung", () => {
    const zurVorlage = vi.fn();
    const eintrag = belegMenuItems(angaben(), kopf(), vi.fn(), zurVorlage).find((i) => i.key === "vorlage");
    eintrag?.onSelect?.();
    expect(zurVorlage).toHaveBeenCalledWith(belegId);
  });

  it("zeigt ihn nicht, wenn die Dauerbelege unter Einstellungen › Bereiche ausgeblendet sind", () => {
    expect(belegMenuItems(angaben(), kopf(), vi.fn(), null).some((i) => i.key === "vorlage")).toBe(false);
  });

  it("zeigt ihn ohne Hinweis auf einen angekündigten Abschlag nicht", () => {
    expect(punkte(angaben({ rest: { angekuendigterAbschlag: false } })).some((i) => i.key === "vorlage")).toBe(false);
  });

  it("zeigt ihn auch bei „Laut KI kein Beleg“ (Vertrag) am offenen Original", () => {
    const eintrag = punkte(angaben({ rest: { angekuendigterAbschlag: false, keinBeleg: true } })).find((i) => i.key === "vorlage");
    expect(eintrag).toMatchObject({ key: "vorlage", label: "Als Vorlage anlegen", disabled: false });
  });

  it("zeigt ihn nicht, wenn eine Vorlage mit derselben Datei besteht", () => {
    expect(
      punkte(angaben({ rest: { vorlagen: [{ id: "vorlage-1", name: "Abschlag" }], inVorlage: true, zustand: "in_vorlage" } })).some((i) => i.key === "vorlage"),
    ).toBe(false);
  });

  it("zeigt ihn bei abgelegten, gebuchten und Termin-Belegen nicht", () => {
    expect(punkte(angaben({ document: { abgelegtAm: "2026-12-16T10:00:00Z" }, rest: { zustand: "abgelegt" } })).some((i) => i.key === "vorlage")).toBe(false);
    expect(
      punkte(angaben({ document: { status: "gebucht", extractionStatus: "fertig" }, rest: { zustand: "gebucht" } })).some((i) => i.key === "vorlage"),
    ).toBe(false);
    expect(punkte(angaben({ document: { recurringDocumentId: "vorlage-1" } })).some((i) => i.key === "vorlage")).toBe(false);
  });

  it("„Als Dauerbeleg anlegen“ an der gewöhnlichen Rechnung, offen wie gebucht, statt „Als Vorlage anlegen“ (#4479)", () => {
    const rechnung = { reverseCharge: null, abrechnung: null, net: 119_000, tax: 0 };
    const daten = (document: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) =>
      angaben({ document: { ...rechnung, ...document }, rest: { angekuendigterAbschlag: false, keineRechnung: false, selfBillingNumber: null, ...rest } });
    const namen = (data: Detail, head = kopf()) => punkte(data, head).map((i) => i.label);
    for (const status of ["neu", "gebucht", "wartend"]) {
      expect(namen(daten({ status }))).toContain("Als Dauerbeleg anlegen");
      expect(namen(daten({ status }))).not.toContain("Als Vorlage anlegen");
    }
    const zurVorlage = vi.fn();
    belegMenuItems(daten(), kopf(), vi.fn(), zurVorlage)
      .find((i) => i.key === "dauerbeleg")
      ?.onSelect?.();
    expect(zurVorlage).toHaveBeenCalledWith(belegId);
    // Mit Hinweis bleibt es bei der Vorlagegrundlage (#3298)
    const abschlag = namen(daten({}, { angekuendigterAbschlag: true, keineRechnung: true }));
    expect(abschlag).toContain("Als Vorlage anlegen");
    expect(abschlag).not.toContain("Als Dauerbeleg anlegen");
    expect(namen(daten({ status: "gebucht" }, { cancellation: { id: "s" } }))).not.toContain("Als Dauerbeleg anlegen");
    expect(namen(daten({}, { selfBillingNumber: "GS-1" }))).not.toContain("Als Dauerbeleg anlegen");
    expect(namen(daten(), kopf(false))).not.toContain("Als Dauerbeleg anlegen");
    // Dauerbelege unter Einstellungen › Bereiche ausgeblendet
    expect(belegMenuItems(daten(), kopf(), vi.fn(), null).map((i) => i.key)).not.toContain("dauerbeleg");
  });

  it("führt zur übernommenen Rechnung oder Gutschrift aus derselben Datei (#3744)", () => {
    const label = (rechnungDocumentType: string | null) =>
      punkte(angaben({ rest: { zustand: "abgelegt", rechnungId: "r-1", rechnungDocumentType } })).find((i) => i.key === "rechnung")?.label;
    expect(label("gutschrift")).toBe("Zur Gutschrift");
    expect(label(null)).toBe("Zur Rechnung");
  });

  it("„An Kunden weiterberechnen“ nur für Inhaber, mit „Rechnungen schreiben“ und solange vom Aufwand etwas frei ist (#1519)", () => {
    const weiterberechnen = vi.fn();
    const mit = (cost: number | null, vergeben: number, head: Partial<BelegHeadState> = {}) =>
      punkte(angaben({ rest: { weiterberechnung: { cost, recharges: vergeben > 0 ? [{ costCents: vergeben }] : [], fromReplaced: [] } } }), {
        ...kopf(),
        weiterberechnen,
        ...head,
      }).find((i) => i.key === "weiterberechnen");
    mit(9_000, 5_000)?.onSelect?.();
    expect(weiterberechnen).toHaveBeenCalledOnce();
    expect(mit(9_000, 9_000)).toBeUndefined();
    // Storniert oder ohne eigenen Aufwand (etwa ein Anlagegut): keine Grenze, also nichts anzubieten
    expect(mit(null, 0)).toBeUndefined();
    expect(mit(9_000, 0, { inhaber: false })).toBeUndefined();
    expect(mit(9_000, 0, { weiterberechnen: null })).toBeUndefined();
    expect(punkte(angaben({ rest: { weiterberechnung: null } }), { ...kopf(), weiterberechnen }).some((i) => i.key === "weiterberechnen")).toBe(false);
  });

  it("zeigt ihn nicht, wer nicht buchen darf", () => {
    expect(punkte(angaben(), kopf(false)).some((i) => i.key === "vorlage")).toBe(false);
  });

  it("rendert an einer Vorlagegrundlage keinen Buchen-Knopf (Kopf und Handy-Leiste)", () => {
    const gerendert = (zustand: Detail["zustand"], dokument: Record<string, unknown> = {}) =>
      renderToStaticMarkup(
        createElement(BelegHead, {
          data: angaben({ document: dokument, rest: { zustand, inVorlage: zustand === "in_vorlage" } }),
          headState: kopf(),
          preview: { pinned: true } as Parameters<typeof BelegHead>[0]["preview"],
          go: () => {},
        }),
      );
    const leiste = (zustand: Detail["zustand"]) =>
      renderToStaticMarkup(
        createElement(BelegActionBar, {
          data: angaben({ rest: { zustand, inVorlage: zustand === "in_vorlage" } }),
          headState: kopf(),
          preview: { pinned: true } as Parameters<typeof BelegActionBar>[0]["preview"],
        }),
      );
    for (const zustand of ["abgelegt", "in_vorlage"] as const) {
      const kopfHtml = gerendert(zustand, zustand === "abgelegt" ? { abgelegtAm: "2026-12-16T10:00:00Z" } : {});
      expect(kopfHtml).toContain("Speichern");
      expect(kopfHtml).not.toContain(">Buchen<");
      expect(kopfHtml).not.toContain("wird über den Dauerbeleg gebucht.");
      expect(leiste(zustand)).not.toContain(">Buchen<");
    }
    // Ein offener Beleg behält den Knopf
    const offen = gerendert("neu");
    expect(offen).toContain(">Buchen<");
    expect(leiste("neu")).toContain(">Buchen<");
  });

  it("beschriftet die Statusanzeige bei Abgelegt und In Vorlage übernommen", () => {
    const gerendert = (zustand: Detail["zustand"], dokument: Record<string, unknown> = {}) =>
      renderToStaticMarkup(
        createElement(BelegHead, {
          data: angaben({ document: dokument, rest: { zustand, inVorlage: zustand === "in_vorlage" } }),
          headState: kopf(),
          preview: { pinned: true } as Parameters<typeof BelegHead>[0]["preview"],
          go: () => {},
        }),
      );
    expect(gerendert("abgelegt", { abgelegtAm: "2026-12-16T10:00:00Z" })).toContain("Abgelegt");
    expect(gerendert("in_vorlage")).toContain("In Vorlage übernommen");
  });

  it("bietet „Ablegen rückgängig“ an einer übernommenen Datei erst nach dem Storno der Rechnung an (#3543)", () => {
    const ruecknehmbar = (abgelegtGrund: string, rechnungStorniert: boolean, head = kopf(), rechnungId: string | null = "r-1") =>
      punkte(
        angaben({ document: { abgelegtAm: "2026-12-16T10:00:00Z", abgelegtGrund }, rest: { zustand: "abgelegt", rechnungId, rechnungStorniert } }),
        head,
      ).some((i) => i.label === "Ablegen rückgängig");
    expect(ruecknehmbar("kein_buchungsbeleg", false, kopf(), null)).toBe(true);
    // Auch ein vorher von Hand abgelegter Beleg bleibt abgelegt, solange die Rechnung aus derselben Datei gilt
    for (const grund of ["kein_buchungsbeleg", "gutschrift", "ausgangsrechnung"]) {
      expect(ruecknehmbar(grund, false)).toBe(false);
      expect(ruecknehmbar(grund, true)).toBe(true);
      expect(ruecknehmbar(grund, true, kopf(false))).toBe(false);
    }
  });

  it("sperrt „Mit KI neu auslesen“ an der Vorlagegrundlage und nennt den Grund", () => {
    const punkt = (rest: Record<string, unknown>) => punkte(angaben({ rest })).find((i) => i.key === "ki");
    expect(punkt({})).toMatchObject({ disabled: false });
    expect(punkt({})?.hinweis).toBeUndefined();
    for (const zustand of ["abgelegt", "in_vorlage"] as const) {
      expect(punkt({ zustand, inVorlage: zustand === "in_vorlage" })).toMatchObject({
        disabled: true,
        hinweis: "Eine Vorlagegrundlage wird nicht neu ausgelesen.",
      });
    }
  });
});
