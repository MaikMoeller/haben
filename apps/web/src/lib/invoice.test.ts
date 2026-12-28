import { describe, expect, it } from "vitest";
import { customerDraft, invoiceTitle, steuerBeiKundenwechsel, vorgewaehlterAnsprechpartner } from "./invoice.ts";

describe("invoiceTitle", () => {
  it("nennt Abschlags- und Schlussrechnung nur bei Rechnungen", () => {
    expect(invoiceTitle("rechnung", null)).toBe("Rechnung");
    expect(invoiceTitle("rechnung", "abschlag")).toBe("Abschlagsrechnung");
    expect(invoiceTitle("storno", "schluss")).toBe("Stornorechnung");
    expect(invoiceTitle("angebot")).toBe("Angebot");
  });

  it("nennt eine im Gutschriftverfahren erhaltene Gutschrift so, nie ihr Storno (#3744)", () => {
    expect(invoiceTitle("rechnung", null, "gutschrift")).toBe("Gutschrift");
    expect(invoiceTitle("rechnung", null, null)).toBe("Rechnung");
    expect(invoiceTitle("storno", null, null)).toBe("Stornorechnung");
  });
});

describe("customerDraft (#1557)", () => {
  const draft = {
    contactId: null as string | null,
    format: "zugferd" as const,
    language: "de",
    paymentTermDays: 14,
    skonto: [] as { days: number; percentBp: number }[],
  };
  const kunde = { id: "k1", isCustomer: true, defaultFormat: null, leitwegId: null, language: "en", skonto: null };
  const firmenSkonto = [
    { days: 7, percentBp: 200 },
    { days: 30, percentBp: 100 },
  ];

  it("übernimmt Bestellung und Vertrag des Kunden, ohne Vorgabe bleiben sie leer (#688)", () => {
    const rahmen = { ...kunde, buyerOrderReference: "4500012345", contractReference: "RV-7" };
    expect(customerDraft(draft, [rahmen], "k1", firmenSkonto)).toMatchObject({ buyerOrderReference: "4500012345", contractReference: "RV-7" });
    expect(customerDraft(draft, [kunde], "k1", firmenSkonto)).toMatchObject({ buyerOrderReference: "", contractReference: "" });
  });

  it("übernimmt Sprache, Format und Skonto des Kunden wie beim Wählen im Editor", () => {
    // Skonto aus den Firmendaten ohne eigenes; Fristen über das Zahlungsziel hinaus entfallen
    expect(customerDraft(draft, [kunde], "k1", firmenSkonto)).toMatchObject({
      contactId: "k1",
      language: "en",
      format: "zugferd",
      skonto: [{ days: 7, percentBp: 200 }],
    });
    // Mit Leitweg-ID XRechnung, ein eigenes Format geht vor
    expect(customerDraft(draft, [{ ...kunde, leitwegId: "991-12345-67" }], "k1", firmenSkonto)?.format).toBe("xrechnung-cii");
    expect(customerDraft(draft, [{ ...kunde, leitwegId: "991-12345-67", defaultFormat: "xrechnung-ubl" as const }], "k1", firmenSkonto)?.format).toBe(
      "xrechnung-ubl",
    );
    expect(customerDraft(draft, [{ ...kunde, skonto: [{ days: 10, percentBp: 300 }] }], "k1", firmenSkonto)?.skonto).toEqual([{ days: 10, percentBp: 300 }]);
  });

  it("übernimmt das Zahlungsziel des Kunden und misst das Skonto daran, sonst das aus den Firmendaten (#2585)", () => {
    expect(customerDraft(draft, [{ ...kunde, paymentTermDays: 30 }], "k1", firmenSkonto)).toMatchObject({ paymentTermDays: 30, skonto: firmenSkonto });
    expect(customerDraft(draft, [{ ...kunde, paymentTermDays: 0 }], "k1", firmenSkonto)).toMatchObject({ paymentTermDays: 0, skonto: [] });
    expect(customerDraft(draft, [{ ...kunde, paymentTermDays: null }], "k1", firmenSkonto)?.paymentTermDays).toBe(draft.paymentTermDays);
  });

  it("übernimmt das bevorzugte Zahlungskonto des Kunden, solange es das Konto gibt (#1887)", () => {
    const mitVorgabe = [{ ...kunde, bankverbindungId: "b1" }];
    expect(customerDraft(draft, mitVorgabe, "k1", firmenSkonto, [], [{ id: "b1" }])?.bankverbindungId).toBe("b1");
    expect(customerDraft(draft, mitVorgabe, "k1", firmenSkonto, [], [])?.bankverbindungId).toBeNull();
    expect(customerDraft(draft, [kunde], "k1", firmenSkonto)?.bankverbindungId).toBeNull();
  });

  it("übernimmt die gespeicherte Lieferanschrift, die Vorgabe ist, als Kopie (#913)", () => {
    const lager = { name: "Lager Süd", strasse: "Lagerweg 7", plz: "80331", ort: "München", land: "DE" };
    const baustelle = { name: "Baustelle", strasse: "Kaiserkai 1", plz: "20457", ort: "Hamburg", land: "DE" };
    const mit = (vorgabe: boolean) => [
      {
        ...kunde,
        lieferanschriften: [
          { ...baustelle, vorgabe: false },
          { ...lager, vorgabe },
        ],
      },
    ];
    expect(customerDraft(draft, mit(true), "k1", firmenSkonto)?.deliveryAddress).toEqual(lager);
    expect(customerDraft(draft, mit(false), "k1", firmenSkonto)?.deliveryAddress).toBeNull();
    expect(customerDraft(draft, [kunde], "k1", firmenSkonto)?.deliveryAddress).toBeNull();
  });

  describe("Umsatzsteuer-Vorgabe des Kunden (#2512)", () => {
    const entwurf = {
      ...draft,
      taxTreatment: "regulaer" as const,
      exemptionReason: "",
      lines: [
        { description: "Montage", taxRate: 1900 as const },
        { description: "Material", taxRate: 700 as const },
      ],
    };

    it("beginnt mit der Behandlung des Kunden; ein fester Satz gilt für alle Positionen", () => {
      const ulmer = { ...kunde, taxTreatment: "bauleistung_13b" as const, taxExemption: null };
      expect(customerDraft(entwurf, [ulmer], "k1", firmenSkonto)).toMatchObject({
        taxTreatment: "bauleistung_13b",
        taxDetails: { exemption: null, foreignPlace: null },
        exemptionReason: "",
        lines: [
          { description: "Montage", taxRate: 0 },
          { description: "Material", taxRate: 0 },
        ],
      });
    });

    it("übernimmt bei „steuerfrei“ die Vorschrift samt Hinweis", () => {
      const schule = { ...kunde, taxTreatment: "steuerfrei" as const, taxExemption: { number: "21" } };
      const neu = customerDraft(entwurf, [schule], "k1", firmenSkonto);
      expect(neu?.taxDetails?.exemption).toEqual({ number: "21" });
      expect(neu?.exemptionReason).toMatch(/§ 4 Nr\. 21/);
    });

    it("ohne Vorgabe oder wenn sie nicht zur Kleinunternehmerregelung passt, bleibt der Entwurf", () => {
      expect(customerDraft(entwurf, [kunde], "k1", firmenSkonto)).toMatchObject({ taxTreatment: "regulaer", lines: entwurf.lines });
      const ku = { ...entwurf, taxTreatment: "kleinunternehmer" as const };
      const ulmer = { ...kunde, taxTreatment: "bauleistung_13b" as const, taxExemption: null };
      expect(customerDraft(ku, [ulmer], "k1", firmenSkonto, [], [], true)).toMatchObject({ taxTreatment: "kleinunternehmer" });
    });
  });

  it("ein reiner Lieferant oder ein unbekannter Kontakt wird nicht vorausgewählt", () => {
    expect(customerDraft(draft, [{ ...kunde, isCustomer: false }], "k1", firmenSkonto)).toBeNull();
    expect(customerDraft(draft, [kunde], "k2", firmenSkonto)).toBeNull();
    expect(customerDraft(draft, [kunde], undefined, firmenSkonto)).toBeNull();
  });
});

describe("steuerBeiKundenwechsel (#2512)", () => {
  const zeilen = [{ taxRate: 1900 }, { taxRate: 700 }];
  const ulmer = { taxTreatment: "bauleistung_13b" as const, taxExemption: null };

  it("setzt die Behandlung des neuen Kunden und den festen Satz", () => {
    expect(steuerBeiKundenwechsel(ulmer, false, "regulaer", zeilen)).toMatchObject({
      taxTreatment: "bauleistung_13b",
      taxDetails: { exemption: null },
      exemptionReason: "",
      lines: [{ taxRate: 0 }, { taxRate: 0 }],
    });
  });

  it("ohne Vorgabe zurück zur Firmenvorgabe; aus einem festen Satz wird der Regelsatz", () => {
    expect(steuerBeiKundenwechsel(undefined, false, "bauleistung_13b", [{ taxRate: 0 }])).toEqual({
      taxTreatment: "regulaer",
      taxDetails: null,
      exemptionReason: "",
      lines: [{ taxRate: 1900 }],
    });
    // War die Behandlung schon frei wählbar, bleiben die Sätze der Positionen
    expect(steuerBeiKundenwechsel({ taxTreatment: null, taxExemption: null }, false, "regulaer", zeilen).lines).toEqual(zeilen);
    expect(steuerBeiKundenwechsel(ulmer, true, "kleinunternehmer", [{ taxRate: 0 }])).toMatchObject({
      taxTreatment: "kleinunternehmer",
      lines: [{ taxRate: 0 }],
    });
  });
});

describe("vorgewaehlterAnsprechpartner (#1335, #3880)", () => {
  const person = (id: string, mehr: { contactId?: string; deactivated?: boolean; isDefault?: boolean } = {}) => ({
    id,
    contactId: "k1",
    deactivated: false,
    isDefault: false,
    ...mehr,
  });

  it("gibt ohne Standard den einzigen aktiven Ansprechpartner des Kunden", () => {
    expect(vorgewaehlterAnsprechpartner([person("p1"), person("p9", { contactId: "k2" })], "k1")).toBe("p1");
    // Eine deaktivierte Person zählt nicht mit
    expect(vorgewaehlterAnsprechpartner([person("p1"), person("p2", { deactivated: true })], "k1")).toBe("p1");
  });

  it("wählt ohne Standard bei keinem oder mehreren aktiven niemanden", () => {
    expect(vorgewaehlterAnsprechpartner([], "k1")).toBe("");
    expect(vorgewaehlterAnsprechpartner([person("p1", { deactivated: true })], "k1")).toBe("");
    expect(vorgewaehlterAnsprechpartner([person("p1"), person("p2")], "k1")).toBe("");
  });

  it("gibt bei mehreren aktiven den Standard, unabhängig von der Reihenfolge", () => {
    const standard = person("p2", { isDefault: true });
    expect(vorgewaehlterAnsprechpartner([person("p1"), standard, person("p3")], "k1")).toBe("p2");
    expect(vorgewaehlterAnsprechpartner([standard, person("p1")], "k1")).toBe("p2");
  });

  it("nimmt nur den Standard des gewählten Kunden", () => {
    const fremd = person("p9", { contactId: "k2", isDefault: true });
    expect(vorgewaehlterAnsprechpartner([fremd, person("p1"), person("p2")], "k1")).toBe("");
    expect(vorgewaehlterAnsprechpartner([fremd, person("p1")], "k1")).toBe("p1");
  });

  it("belegt ihn im Entwurf für einen Kunden vor (customerDraft)", () => {
    const draft = { contactId: null as string | null, format: "zugferd" as const, language: "de", paymentTermDays: 14, skonto: [] };
    const kunde = { id: "k1", isCustomer: true, defaultFormat: null, leitwegId: null, language: "de", skonto: null };
    expect(customerDraft(draft, [kunde], "k1", [], [person("p1")])?.contactPersonId).toBe("p1");
    expect(customerDraft(draft, [kunde], "k1", [], [person("p1"), person("p2")])?.contactPersonId).toBe("");
    expect(customerDraft(draft, [kunde], "k1", [], [person("p1"), person("p2", { isDefault: true })])?.contactPersonId).toBe("p2");
  });
});
