import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { SevDocumentPos, SevInvoice } from "./types.ts";
import { mapSevRecurringInvoice, sevBilling, sevPlaceholders, sevPlainText } from "./vorlagen.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../test-fixtures/sevdesk/buchhaltung-1.0/${name}`, import.meta.url), "utf8"));
const templates = fixture("rechnungsvorlage-wkr.json") as {
  invoice: SevInvoice;
  positions: SevDocumentPos[];
}[];
const generated = fixture("rechnungen-aus-vorlage.json") as SevInvoice[];
const byId = (id: string) => templates.find((t) => String(t.invoice.id) === id)!;

const v2 = JSON.parse(readFileSync(new URL("../../test-fixtures/sevdesk/buchhaltung-2.0/rechnungsvorlage-wkr.json", import.meta.url), "utf8")) as {
  vorlage: SevInvoice;
  positions: SevDocumentPos[];
  erzeugteRechnungen: SevInvoice[];
}[];

describe("sevDesk-Vorlagen wiederkehrender Rechnungen", () => {
  it("leitet nachfällig und vorschüssig aus den erzeugten Rechnungen ab", () => {
    // ID_26: zwei Rechnungen am Monatsende für den Monat; ID_20: eine am Monatsanfang
    expect(sevBilling("ID_26", generated)).toEqual({
      billing: "nachfaellig",
      evidence: 2,
    });
    expect(sevBilling("ID_20", generated)).toEqual({
      billing: "vorschuessig",
      evidence: 1,
    });
    expect(sevBilling("ID_15", generated)).toEqual({
      billing: "unklar",
      evidence: 0,
    });
  });

  it("liest an Vorlagen aus Version 2.0 vorschüssig ab; später fertiggestellte Rechnungen lassen es offen", () => {
    const result = Object.fromEntries(
      v2.map(({ vorlage, positions, erzeugteRechnungen }) => {
        const mapped = mapSevRecurringInvoice(vorlage, positions, erzeugteRechnungen);
        return [`${vorlage.id} ${vorlage.accountIntervall} ${vorlage.status}`, mapped.ok ? mapped.billing : "nicht übernommen"];
      }),
    );
    expect(result).toEqual({
      "ID_1 P0Y1M 100": "vorschuessig",
      "ID_11 P0Y3M 100": "vorschuessig",
      // Jahresvorlage: Rechnungsdatum im Lauf des Jahres, nicht am Anfang
      "ID_17 P1Y 100": "unklar",
      "ID_23 P0Y3M 50": "vorschuessig",
      "ID_29 P0Y3M 50": "vorschuessig",
      // Wochenvorlage ohne erzeugte Rechnung
      "ID_35 P0Y0M1W 100": "unklar",
    });
  });

  it("bleibt unklar, wenn sich die erzeugten Rechnungen widersprechen", () => {
    const mixed = [generated[0]!, { ...generated[2]!, origin: { id: "ID_26", objectName: "Invoice" } }];
    expect(sevBilling("ID_26", mixed).billing).toBe("unklar");
  });

  it("listet die Platzhalter je einmal und lässt sie im Text stehen", () => {
    expect(sevPlaceholders(["Rechnung [%Rechnungsnummer%]", "Zahlbar [%ZAHLUNGSZIEL%] [%KONTAKTPERSON%]", "[%ZAHLUNGSZIEL%]", null])).toEqual([
      "[%Rechnungsnummer%]",
      "[%ZAHLUNGSZIEL%]",
      "[%KONTAKTPERSON%]",
    ]);
    expect(sevPlainText("<p>Hallo [%KONTAKTPERSON%],</p><p>danke &amp; Gruß<br/>Team</p>")).toBe("Hallo [%KONTAKTPERSON%],\ndanke & Gruß\nTeam");
    expect(sevPlainText("<anon>")).toBe("<anon>");
  });

  it("übernimmt die Wochenvorlage ID_35 aus Version 2.0 (#1691)", () => {
    const { vorlage, positions, erzeugteRechnungen } = v2.find((t) => t.vorlage.id === "ID_35")!;
    const mapped = mapSevRecurringInvoice(vorlage, positions, erzeugteRechnungen);
    if (!mapped.ok) throw new Error(mapped.reason);
    expect(mapped.template).toMatchObject({ recurrence: "P1W", nextDate: "2022-08-01", servicePeriod: "keiner" });
    expect(mapped.hints.join(" ")).toContain("unklar");
  });

  /** Rechnungen, die sevDesk aus ID_26 erzeugt hat: je Rechnungsdatum der Beginn des Zeitraums, Ende am Rechnungsdatum (nachfällig) */
  const erzeugt = (...zeitraeume: [datum: string, von: string][]) =>
    zeitraeume.map(
      ([datum, von]) =>
        ({
          invoiceType: "RE",
          origin: { id: "ID_26", objectName: "Invoice" },
          invoiceDate: `${datum}T12:00:00+01:00`,
          deliveryDate: `${von}T12:00:00+01:00`,
          deliveryDateUntil: `${datum}T12:00:00+01:00`,
        }) as SevInvoice,
    );
  const nachfaellig = (intervall: string, naechste: string, rechnungen: SevInvoice[]) => {
    const t = byId("ID_26");
    const mapped = mapSevRecurringInvoice(
      { ...t.invoice, accountIntervall: intervall, accountNextInvoice: `${naechste}T12:00:00+01:00` },
      t.positions,
      rechnungen,
    );
    if (!mapped.ok) throw new Error(mapped.reason);
    expect(mapped.billing).toBe("nachfaellig");
    return mapped;
  };

  it("bildet nachfällige Wochen mit dem Zeitraum bis zum Rechnungsdatum ab, wenn die erzeugten Rechnungen ihn haben (#2516)", () => {
    const wieBis = nachfaellig("P0Y0M2W", "2026-12-20", erzeugt(["2026-11-22", "2026-11-09"], ["2026-12-06", "2026-11-23"]));
    expect(wieBis.template.servicePeriod).toBe("bis");
    expect(wieBis.hints.join(" ")).not.toMatch(/Nachfällig|Leistungszeitraum/);
    // 15 statt 14 Tage: Der Beginn passt nicht, Haben setzt keinen Zeitraum und sagt es
    const anders = nachfaellig("P0Y0M2W", "2026-12-20", erzeugt(["2026-11-22", "2026-11-08"], ["2026-12-06", "2026-11-23"]));
    expect(anders.template.servicePeriod).toBe("keiner");
    expect(anders.hints.join(" ")).toContain("Nachfällig in Wochen");
  });

  it("bildet nachfällige Quartale am Monatsende bis zum Rechnungsmonat ab, mit Termin am Monatsende (#2516)", () => {
    const quartale = erzeugt(["2026-09-30", "2026-07-01"], ["2026-12-31", "2026-10-01"]);
    const mapped = nachfaellig("P0Y3M", "2027-03-31", quartale);
    expect(mapped.template).toMatchObject({ recurrence: "P3M", nextDate: "2027-03-31", anchorDay: 31, servicePeriod: "bis" });
    expect(mapped.hints.join(" ")).not.toMatch(/Nachfällig|Leistungszeitraum/);
    // Ende Februar ist Monatsende: Der Termin bleibt danach am Monatsende
    const februar = nachfaellig("P0Y3M", "2027-02-28", erzeugt(["2026-11-30", "2026-09-01"]));
    expect(februar.template).toMatchObject({ anchorDay: 31, servicePeriod: "bis" });
    // Der nächste Termin mitten im Monat passt nicht zu ganzen Monaten
    const mitten = nachfaellig("P0Y3M", "2027-03-15", quartale);
    expect(mitten.template).toMatchObject({ anchorDay: 15, servicePeriod: "keiner" });
    expect(mitten.hints.join(" ")).toContain("Nachfällig über mehrere Monate");
  });

  it("nachfälliges Quartal am 30.: Termin 30.09. ist Monatsende, die erzeugten Rechnungen am 30.03. nicht (#2516)", () => {
    const mapped = nachfaellig("P0Y3M", "2026-09-30", erzeugt(["2026-03-30", "2025-12-31"], ["2026-06-30", "2026-03-31"]));
    // sevDesk rechnet am 30. ab (30.03., 30.06.); Haben darf die folgenden Termine nicht auf den 31.12. und 31.03. schieben
    expect(mapped.template).toMatchObject({ anchorDay: 30, servicePeriod: "keiner" });
    expect(mapped.hints.join(" ")).toContain("Nachfällig über mehrere Monate");
  });

  it("nimmt bei Monatsrechnungen einer Vorlage mit Quartalsintervall keinen Zeitraum an (#2516)", () => {
    // Die Rechnungen von ID_26 decken je einen Monat: Zum Quartal passen sie nicht
    const mapped = nachfaellig("P0Y3M", "2026-12-31", generated);
    expect(mapped.template.servicePeriod).toBe("keiner");
    expect(mapped.hints.join(" ")).toContain("Nachfällig über mehrere Monate");
  });

  it("vergleicht nur die Rechnungen der Vorlage, nicht alle aus GET /Invoice (#2516)", () => {
    // GET /Invoice liefert alle Rechnungen: hier zusätzlich die von ID_20 (vorschüssig, Monat) und eine ohne Vorlage
    const fremd = {
      invoiceType: "RE",
      origin: null,
      invoiceDate: "2026-11-25T12:00:00+01:00",
      deliveryDate: "2026-11-25T12:00:00+01:00",
      deliveryDateUntil: null,
    } as unknown as SevInvoice;
    const alle = [...generated.filter((i) => String(i.origin?.id) !== "ID_26"), fremd];
    const wochen = nachfaellig("P0Y0M2W", "2026-12-20", [...erzeugt(["2026-11-22", "2026-11-09"], ["2026-12-06", "2026-11-23"]), ...alle]);
    expect(wochen.template.servicePeriod).toBe("bis");
    const quartale = nachfaellig("P0Y3M", "2027-03-31", [...erzeugt(["2026-09-30", "2026-07-01"], ["2026-12-31", "2026-10-01"]), ...alle]);
    expect(quartale.template).toMatchObject({ anchorDay: 31, servicePeriod: "bis" });
  });

  it("bildet die nachfällige Monatsvorlage mit Termin am Monatsende ab", () => {
    const t = byId("ID_26");
    const raw = {
      ...t.invoice,
      accountNextInvoice: "2026-11-30T12:00:00+01:00",
    };
    const mapped = mapSevRecurringInvoice(raw, t.positions, generated);
    if (!mapped.ok) throw new Error(mapped.reason);
    expect(mapped.billing).toBe("nachfaellig");
    expect(mapped.billingEvidence).toBe(2);
    expect(mapped.template).toMatchObject({
      recurrence: "P1M",
      nextDate: "2026-11-30",
      anchorDay: 31,
      servicePeriod: "laufend",
      endDate: null,
      priceMode: "netto",
      taxTreatment: "regulaer",
      note: "<anon> [%ZAHLUNGSZIEL%] [%KONTAKTPERSON%]",
    });
    expect(mapped.template.lines).toEqual([
      {
        description: "<anon>",
        detail: "",
        itemNumber: "",
        quantity: 1000,
        unit: "Stk.",
        unitPrice: 10000,
        taxRate: 1900,
      },
      {
        description: "<anon>",
        detail: "<anon>",
        itemNumber: "",
        quantity: 1000,
        unit: "Stk.",
        unitPrice: 10000,
        taxRate: 1900,
      },
    ]);
    expect(mapped.placeholders).toEqual(["[%ZAHLUNGSZIEL%]", "[%KONTAKTPERSON%]"]);
    expect(mapped.contactSevdeskId).toBe(String(t.invoice.contact!.id));
    expect(mapped.sevStatus).toBe("100");
    expect(mapped.paymentTermDays).toBe(1);
  });

  it.each([
    [null, null],
    [undefined, null],
    ["", null],
    ["0", 0],
    [14, 14],
    ["14.00", 14],
    ["120", 120],
  ])("liest das Zahlungsziel %j als %j, ohne Hinweis", (timeToPay, days) => {
    const t = byId("ID_20");
    const mapped = mapSevRecurringInvoice({ ...t.invoice, timeToPay }, t.positions, generated);
    if (!mapped.ok) throw new Error(mapped.reason);
    expect(mapped.paymentTermDays).toBe(days);
    expect(mapped.hints.join(" ")).not.toContain("Zahlungsziel");
  });

  it.each([
    ["121", "121"],
    ["-5", "-5"],
    ["14.5", "14,5"],
  ])("nennt das Zahlungsziel %s, das Haben nicht kennt, statt es zu ändern", (timeToPay, shown) => {
    const t = byId("ID_20");
    const mapped = mapSevRecurringInvoice({ ...t.invoice, timeToPay }, t.positions, generated);
    if (!mapped.ok) throw new Error(mapped.reason);
    expect(mapped.paymentTermDays).toBeNull();
    expect(mapped.hints).toContain(`Zahlungsziel ${shown} Tage kennt Haben nicht; es gilt das des Kunden, sonst das der Firma.`);
  });

  it("bildet die vorschüssige Vorlage mit laufendem Zeitraum ab", () => {
    const t = byId("ID_20");
    const mapped = mapSevRecurringInvoice(t.invoice, t.positions, generated);
    if (!mapped.ok) throw new Error(mapped.reason);
    expect(mapped.billing).toBe("vorschuessig");
    expect(mapped.template).toMatchObject({
      servicePeriod: "laufend",
      anchorDay: 15,
      nextDate: "2024-01-15",
    });
  });

  it("lässt den Leistungszeitraum ohne erzeugte Rechnung offen und sagt es", () => {
    const t = byId("ID_26");
    const mapped = mapSevRecurringInvoice(t.invoice, t.positions, []);
    if (!mapped.ok) throw new Error(mapped.reason);
    expect(mapped.billing).toBe("unklar");
    expect(mapped.template.servicePeriod).toBe("keiner");
    expect(mapped.hints.join(" ")).toContain("In sevDesk nachsehen");
  });

  it("nimmt bei Bruttopreisen den Bruttopreis und bei leerer Bezeichnung einen Ersatz", () => {
    const t = byId("ID_15");
    const mapped = mapSevRecurringInvoice({ ...t.invoice, accountIntervall: "P0Y3M" }, t.positions, generated);
    if (!mapped.ok) throw new Error(mapped.reason);
    expect(mapped.template.priceMode).toBe("brutto");
    expect(mapped.template.recurrence).toBe("P3M");
    expect(mapped.template.lines[0]).toMatchObject({
      description: "Position",
      unitPrice: 0,
      taxRate: 1900,
    });
    expect(mapped.hints.join(" ")).toContain("keine Bezeichnung");
    expect(mapped.sevStatus).toBe("50");
  });

  it("übernimmt das Enddatum einer beendeten Vorlage", () => {
    const t = byId("ID_20");
    const mapped = mapSevRecurringInvoice(
      {
        ...t.invoice,
        status: "1000",
        accountEndDate: "2025-06-30T00:00:00+02:00",
      },
      t.positions,
      generated,
    );
    if (!mapped.ok) throw new Error(mapped.reason);
    expect(mapped.template.endDate).toBe("2025-06-30");
    expect(mapped.sevStatus).toBe("1000");
  });

  it("lehnt ab, was Haben nicht abbilden kann", () => {
    const t = byId("ID_15");
    const threeWeeks = mapSevRecurringInvoice({ ...t.invoice, accountIntervall: "P0Y0M3W" }, t.positions, generated);
    expect(threeWeeks).toMatchObject({
      ok: false,
      reason: expect.stringContaining("P0Y0M3W"),
    });
    const monthly = { ...t.invoice, accountIntervall: "P0Y1M" };
    expect(mapSevRecurringInvoice({ ...monthly, currency: "USD" }, t.positions, [])).toMatchObject({ ok: false });
    expect(mapSevRecurringInvoice(monthly, [{ ...t.positions[0]!, taxRate: "16" }], [])).toMatchObject({ ok: false });
    expect(mapSevRecurringInvoice(monthly, [{ ...t.positions[0]!, discount: "10" }], [])).toMatchObject({ ok: false });
    expect(mapSevRecurringInvoice(monthly, [], [])).toMatchObject({
      ok: false,
    });
    expect(mapSevRecurringInvoice({ ...monthly, taxType: "custom" }, t.positions, [])).toMatchObject({ ok: false });
  });

  it("übernimmt die Steuerart Kleinunternehmer mit Hinweis", () => {
    const t = byId("ID_20");
    const mapped = mapSevRecurringInvoice(
      { ...t.invoice, smallSettlement: "1" },
      t.positions.map((p) => ({ ...p, taxRate: "0" })),
      [],
    );
    if (!mapped.ok) throw new Error(mapped.reason);
    expect(mapped.template.taxTreatment).toBe("kleinunternehmer");
    expect(mapped.hints.join(" ")).toContain("Kleinunternehmer");
  });
});
