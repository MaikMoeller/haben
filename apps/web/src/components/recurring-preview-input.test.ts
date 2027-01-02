import { describe, expect, it } from "vitest";
import { referenzWerte } from "../lib/referenzen.ts";
import type { RecurringValues } from "./RecurringForm.tsx";
import { recurringPreviewInput } from "./recurring-preview-input.ts";
import { type LineState, newLine, parseLine } from "./RecurringLines.tsx";

/* Eingabe der Vorschau aus dem Formular der Vorlage (#3829); das Blatt selbst prüft recurring-preview.test.ts */

const werte = (patch: Partial<RecurringValues> = {}): RecurringValues => ({
  ...{ name: "Wartung", active: true, contactId: "kunde-1", format: "zugferd", paymentTermDays: 14, intro: "Hallo {ansprechpartner}", note: "" },
  ...{ propertyRetention: false, groupedNumbering: false, taxTreatment: "regulaer", taxDetails: null, exemptionReason: "", priceMode: "netto" },
  ...{ lines: [], recurrence: "P1M", nextDate: "2026-12-31", anchorDay: 31, endDate: null, servicePeriod: "laufend", mode: "entwurf" },
  ...{ sendByMail: false, paymentMethod: "ueberweisung", letterheadProfileId: null, contactPersonId: null },
  ...referenzWerte({}),
  laufzeit: { minTermEnd: null, renewalMonths: null, noticePeriod: null },
  ...patch,
});
const position = (line: Partial<LineState>) => parseLine({ ...newLine(undefined), description: "Wartung", quantity: "1", unitPrice: "50,00", ...line }, false);

describe("Eingabe der Vorschau einer Vorlage", () => {
  it("lässt unvollständige Positionen weg und gibt ihre Gliederung an die Nachbarn", () => {
    const { lines } = recurringPreviewInput(werte(), [
      position({ heading: "Paket Website", unitPrice: "" }),
      position({ description: "Gestaltung" }),
      position({ description: "", subtotalAfter: true }),
    ]);
    expect(lines.map(({ description, heading, subtotalAfter }) => ({ description, heading, subtotalAfter }))).toEqual([
      { description: "Gestaltung", heading: "Paket Website", subtotalAfter: true },
    ]);
  });

  it("lässt gegliedert die Zwischensumme mit ihrem Abschnitt weg", () => {
    const abschnitte = [position({ heading: "Keller" }), position({ heading: "Bad", unitPrice: "", subtotalAfter: true })];
    const zwischensummen = (groupedNumbering: boolean) => recurringPreviewInput(werte({ groupedNumbering }), abschnitte).lines.map((l) => l.subtotalAfter);
    expect(zwischensummen(true)).toEqual([false]);
    expect(zwischensummen(false)).toEqual([true]);
  });

  it("schickt den gewählten Kunden, ohne Wahl keinen", () => {
    expect(recurringPreviewInput(werte(), []).contactId).toBe("kunde-1");
    expect(recurringPreviewInput(werte({ contactId: "" }), []).contactId).toBeNull();
  });

  it("übernimmt jedes Feld, das auf dem Blatt steht", () => {
    const vorlage = {
      ...{ contactPersonId: "person-1", letterheadProfileId: "profil-1", paymentTermDays: 30, paymentMethod: "lastschrift" },
      ...{ recurrence: "P2W", nextDate: "2027-01-31", anchorDay: 31, servicePeriod: "vorher", intro: "Hallo {anrede}", note: "Fällig {faellig}" },
      ...{ propertyRetention: true, groupedNumbering: true, taxTreatment: "steuerfrei", exemptionReason: "§ 4 Nr. 21 UStG", priceMode: "brutto" },
      ...referenzWerte({ buyerOrderReference: "4500012345", contractReference: "RV-7", invoicedObjectIdentifier: "DE-0815", invoicedObjectScheme: "AVE" }),
      taxDetails: { exemption: { number: "21" }, ancillary: null, foreignPlace: null, assetDisposal: false },
    } satisfies Partial<RecurringValues>;
    const zeile = {
      ...{ description: "Wartung {monat}", detail: "Vor Ort", itemNumber: "W-1", unit: "Std.", taxRate: 700, arbeitskosten: true },
      ...{ heading: "Objekt Nord", textAfter: "Termin nach Absprache", subtotalAfter: true, hidePrice: true },
    } satisfies Partial<LineState>;
    expect(recurringPreviewInput(werte(vorlage), [position({ ...zeile, quantity: "2,5", unitPrice: "12,34" })])).toEqual({
      ...{ contactId: "kunde-1", ...vorlage },
      lines: [{ ...zeile, quantity: 2500, unitPrice: 1234 }],
    });
  });

  it("bleibt gleich, wenn sich nur ändert, was nicht auf dem Blatt steht", () => {
    const vorher = recurringPreviewInput(werte(), [position({})]);
    const nachher = recurringPreviewInput(werte({ name: "Anderer Name", active: false, endDate: "2027-12-31", mode: "festschreiben", sendByMail: true }), [
      position({ kost1Id: "kostenstelle-1" }),
    ]);
    expect(nachher).toEqual(vorher);
  });
});
