import { discountInput } from "@haben/core";
import { describe, expect, it } from "vitest";
import { emptyLine, parseLine, positionsFehler, positionsSchluessel, toLineState } from "../lib/editor-lines.ts";
import { editorFieldErrors, editorNumber, editorPayment, pflichtfelderZumFestschreiben, previewTotalsOf } from "./invoice-editor-figures.ts";

describe("Feste Rabatte der Korrekturauswahl im Editor (#3229)", () => {
  const position = { description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: -12000, taxRate: 1900 as const };

  it("übernimmt einen Positionsrabatt und erhält ihn beim Ändern der Menge", () => {
    const discount = { kind: "betrag" as const, value: -2000 };
    const zeile = toLineState({ ...position, discount });
    expect(zeile.discount).toBe("20,00");
    expect(positionsFehler(zeile).rabatt).toBeNull();
    expect(parseLine({ ...zeile, quantity: "2" })).toMatchObject({ valid: true, discount, quantity: 2000 });
    expect(positionsFehler({ ...zeile, unitPrice: "-19,99" }).rabatt).toMatch(/höher/);
  });

  it("prüft die Betragsgrenze auch bei einem negativen Positionsrabatt", () => {
    const zeile = { ...toLineState(position), quantity: "2", unitPrice: "-100.000.000,00" };
    expect(positionsFehler({ ...zeile, discount: "100.000.000,00" }).rabatt).toBeNull();
    expect(positionsFehler({ ...zeile, discount: "100.000.000,01" }).rabatt).toMatch(/höchstens 100\.000\.000,00/);
  });

  it.each([
    ["korrektur", -12000, -1200, -10800, -12852],
    ["rechnung", 12000, 1200, 10800, 12852],
  ] as const)("%s übernimmt das richtige Vorzeichen für den festen Gesamtrabatt", (kind, unitPrice, value, previewNet, previewGross) => {
    const discount = { kind: "betrag" as const, value };
    const state = { kind, discountText: discountInput(discount), skontoRows: [], planRows: [], issueDate: "2026-11-12" };
    const lines = { parsed: [parseLine(toLineState({ ...position, unitPrice }))], deductionPreview: [], grossPrices: false, foreign: false };
    expect(editorPayment(state as never, lines as never, 0, true)).toMatchObject({ discountIssue: null, discount, previewNet, previewGross });
  });
});

describe("Pflichtfelder der Artikel (#1142)", () => {
  it.each([
    ["rechnung", ["Seriennummer fehlt."]],
    ["angebot", []],
    ["korrektur", []],
  ] as const)("%s verlangt zum Festschreiben %j", (kind, fehler) => {
    const lines = [toLineState({ description: "Notebook", itemNumber: "NB-14", quantity: 1000, unit: "Stk.", unitPrice: 100, taxRate: 1900 })];
    const articles = [{ number: "NB-14", description: "Notebook", descriptionEn: "", requiredFields: ["Seriennummer"] }];
    expect(Object.values(pflichtfelderZumFestschreiben({ articles, kind, lines } as never))).toEqual(fehler);
  });
});

describe("Fälligkeit im Rechnungseditor (#2849)", () => {
  it.each([
    ["0", true, "2026-12-10"],
    ["120", true, "2027-04-09"],
    ["14", true, "2026-12-24"],
    ["121", false, ""],
    ["-5", false, ""],
    ["1.5", false, ""],
    ["14 Tage", false, ""],
    ["", false, ""],
    [" ", false, ""],
  ])("zeigt bei %s Tagen nur für ein gültiges Zahlungsziel eine Fälligkeit", (paymentTermDays, termValid, dueDate) => {
    const state = {
      bundesland: null,
      corrects: null,
      initial: { issueDate: "2026-12-10" },
      issueDate: "2026-12-10",
      lastFinalized: {},
      numberCounters: {},
      numberFormat: "RE-{JJJJ}-{NR}",
      numberRunning: false,
      numberMonthly: false,
      numberPerCustomer: false,
      paymentTermDays,
      quote: false,
      validUntil: "",
      contactId: "",
      kind: "rechnung",
      taxTreatment: "regulaer",
    } as Parameters<typeof editorNumber>[0];
    expect(editorNumber(state, null)).toMatchObject({ termValid, dueDate });
  });
});

describe("Summen im Editor einer Rechnungskorrektur (#2079)", () => {
  const line = (unitPrice: number) => ({ quantity: 1000, unitPrice, taxRate: 1900 as const });

  it("zeigt die Steuer aus dem Gesamtstand, wie sie festgeschrieben wird, auch im Dialog „Festschreiben“", () => {
    // Rechnung 100,00 €: −0,50 € für sich −0,10 € Steuer, auf dem Stand 99,50 € → 18,91 € nur −0,09 €
    const basis = [{ rate: 1900, base: 10_000, tax: 1_900 }];
    expect(previewTotalsOf([line(-50)], "netto", null, basis)).toMatchObject({ net: -50, tax: -9, gross: -59 });
  });

  it("rechnet ohne Gesamtstand (Rechnung, Angebot) wie bisher", () => {
    expect(previewTotalsOf([line(-50)], "netto", null, null)).toMatchObject({ net: -50, tax: -10, gross: -60 });
  });
});

describe("Fehler am Hinweis zur Steuerbefreiung im Editor (#2883)", () => {
  const leer = { name: "", strasse: "", plz: "", ort: "", land: "DE", adresszusatz: "" };
  const fehler = (taxTreatment: string, taxNote: string) =>
    editorFieldErrors(
      { lines: [], delivery: { art: "kunde", ...leer }, kind: "rechnung", taxTreatment, contactId: "k", issueDate: "2026-09-25" } as never,
      { validUntilOk: true, termValid: true } as never,
      { taxIssues: [], taxNote } as never,
    ).exemption;

  it("verlangt bei „steuerfrei mit Vorsteuerabzug“ wie bei „steuerfrei“ einen Hinweis, denn ohne ihn scheitert das Festschreiben", () => {
    expect(fehler("steuerfrei", "")).not.toBeNull();
    expect(fehler("steuerfrei_vorsteuer", "")).not.toBeNull();
    expect(fehler("steuerfrei_vorsteuer", "Steuerfrei nach § 4 Nr. 3 UStG.")).toBeNull();
  });

  it("schlägt bei „steuerfrei mit Vorsteuerabzug“ eine Vorschrift aus § 4 Nr. 2 bis 7 vor, nicht § 4 Nr. 14", () => {
    expect(fehler("steuerfrei", "")).toContain("§ 4 Nr. 14 UStG");
    expect(fehler("steuerfrei_vorsteuer", "")).toContain("§ 4 Nr. 2 i. V. m. § 8 Abs. 2 UStG");
  });
});

describe("Fehler einer Kaution stehen am Feld, das sie auslöst (#1664)", () => {
  const leer = { name: "", strasse: "", plz: "", ort: "", land: "DE", adresszusatz: "" };
  const zeile = { ...emptyLine("Psch.", 1900), description: "Kaution", unitPrice: "200,00", kaution: true };
  const fehler = (feld: string) =>
    editorFieldErrors(
      {
        lines: [zeile],
        articles: [],
        delivery: { art: "kunde", ...leer },
        kind: "rechnung",
        taxTreatment: "regulaer",
        contactId: "k",
        issueDate: "2026-09-25",
      } as never,
      { validUntilOk: true, termValid: true } as never,
      { taxIssues: [], taxNote: "", kaution: { feld, text: "Geht nicht" } } as never,
    );

  it("an Währung und Umsatzsteuer, sonst am Einzelpreis der Position", () => {
    expect(fehler("currency").currency).toBe("Geht nicht.");
    expect(fehler("tax").tax).toBe("Geht nicht.");
    expect(fehler("position")[positionsSchluessel(zeile.key, "einzelpreis")]).toBe("Geht nicht.");
    expect(fehler("currency")[positionsSchluessel(zeile.key, "einzelpreis")]).toBeNull();
  });
});
