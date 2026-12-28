import { describe, expect, it } from "vitest";
import type { PrivateUseListEntry, PrivateUseOverview, PrivateUsePlan } from "../../server/modules/fahrtenbuch/index.ts";
import {
  kostenText,
  mitZeitraum,
  neuerPrivatanteil,
  privatanteilBuchung,
  type PrivatanteilEingabe,
  privatanteilFehler,
  privatanteilRechnung,
  sonderfaelleKurz,
  zeigtSonderfaelle,
} from "./-fahrtenbuch-privatanteil-eingabe.ts";
import { privatanteilFuer, stornoFakten, vorschauFakten, vorschauHinweise } from "./-fahrtenbuch-privatanteil-vorschau.ts";

/* Formular und Rückfragen zum Privatanteil (#1092), alle Angaben erfunden */

const gebucht = (month: number, mehr: Partial<PrivateUseListEntry> = {}): PrivateUseListEntry =>
  ({
    id: `buchung-${month}`,
    year: 2026,
    month,
    businessKm: 800,
    totalKm: 1_000,
    runningWithVat: 40_000,
    runningWithoutVat: 10_000,
    leasingWithVat: 0,
    leasingWithoutVat: 0,
    acquisition: 0,
    costShare: 10_000,
    withdrawal: 10_000,
    vatBase: 8_000,
    vat: 1_520,
    partner: null,
    partnerNumber: null,
    date: "2026-12-31",
    reversedOn: null,
    settledByYear: false,
    isSettlement: false,
    kmChanged: false,
    ...mehr,
  }) as PrivateUseListEntry;

const uebersicht = (mehr: Partial<PrivateUseOverview> = {}): PrivateUseOverview => ({
  year: 2026,
  postings: [],
  periods: [41, 42, 45],
  problem: null,
  withVat: true,
  hasAsset: false,
  hasReference: false,
  inputVat: null,
  gbrPartners: null,
  ...mehr,
});

const eingabe = (mehr: Partial<PrivatanteilEingabe> = {}): PrivatanteilEingabe => ({ ...neuerPrivatanteil(uebersicht()), note: "Kontenliste", ...mehr });

describe("neuerPrivatanteil", () => {
  it("beginnt mit dem ersten offenen Zeitraum und ohne Annahme zur Vorsteuer", () => {
    expect(neuerPrivatanteil(uebersicht({ periods: [42, 45] }))).toEqual({
      month: 42,
      costs: {},
      costShare: 10_000,
      inputVat: null,
      note: "",
      gbrPartnerNumber: undefined,
    });
  });

  it("übernimmt Ansatz und Gesellschafter der letzten gültigen Buchung", () => {
    const postings = [
      gebucht(43, { reversedOn: "2026-12-28", costShare: 10_000, partnerNumber: 1 }),
      gebucht(42, { costShare: 2_500, partnerNumber: 2 }),
      gebucht(41, { costShare: 2_500, partnerNumber: 2 }),
    ];
    expect(neuerPrivatanteil(uebersicht({ postings }))).toMatchObject({
      costShare: 2_500,
      gbrPartnerNumber: 2,
    });
  });

  it("fragt nach dem Gesellschafter, wenn die Zeiträume auf mehrere gebucht sind", () => {
    const postings = [gebucht(42, { partnerNumber: 2 }), gebucht(41, { partnerNumber: 1 })];
    expect(neuerPrivatanteil(uebersicht({ postings })).gbrPartnerNumber).toBeUndefined();
  });

  it("übernimmt, was über die Vorsteuer beim Kauf bekannt ist", () => {
    expect(neuerPrivatanteil(uebersicht({ hasAsset: true, inputVat: true })).inputVat).toBe(true);
  });
});

describe("kostenText", () => {
  const postings = [gebucht(42), gebucht(41), gebucht(43, { reversedOn: "2026-12-28" })];

  it("schlägt beim Jahr die Summe der gebuchten Zeiträume vor, ohne stornierte", () => {
    const jahr = { month: 45, costs: {} };
    expect(kostenText(jahr, "runningWithVat", uebersicht({ postings }))).toBe("800,00");
    expect(kostenText(jahr, "leasingWithVat", uebersicht({ postings }))).toBe("");
    expect(kostenText({ month: 43, costs: {} }, "runningWithVat", uebersicht({ postings }))).toBe("");
  });

  it("lässt stehen, was eingegeben ist, auch ein geleertes Feld", () => {
    expect(kostenText({ month: 45, costs: { runningWithVat: "" } }, "runningWithVat", uebersicht({ postings }))).toBe("");
    expect(kostenText({ month: 45, costs: { runningWithVat: "12" } }, "runningWithVat", uebersicht({ postings }))).toBe("12");
  });
});

describe("mitZeitraum", () => {
  const costs = { runningWithVat: "400,00" };

  it("behält die Kosten zwischen Monaten und Quartalen, nicht zwischen Zeitraum und Jahr", () => {
    expect(mitZeitraum(eingabe({ month: 41, costs }), 42)).toMatchObject({ month: 42, costs });
    expect(mitZeitraum(eingabe({ month: 42, costs }), 45)).toEqual(eingabe({ month: 45, costs: {} }));
    expect(mitZeitraum(eingabe({ month: 45, costs }), 42)).toEqual(eingabe({ month: 42, costs: {} }));
  });
});

describe("zeigtSonderfaelle", () => {
  it("Leasing und Elektro stehen beim Fahrzeug aus dem Anlagenverzeichnis nur offen, wenn etwas davon gilt", () => {
    const anlage = uebersicht({ hasAsset: true });
    expect(zeigtSonderfaelle(eingabe(), uebersicht())).toBe(true);
    expect(zeigtSonderfaelle(eingabe(), anlage)).toBe(false);
    expect(zeigtSonderfaelle(eingabe({ costShare: 5_000 }), anlage)).toBe(true);
    expect(zeigtSonderfaelle(eingabe(), { ...anlage, postings: [gebucht(41, { leasingWithVat: 30_000 })] })).toBe(true);
  });
});

describe("sonderfaelleKurz", () => {
  it("nennt eingeklappt, was gesetzt ist: Raten, auch vorgeschlagene, und den gekürzten Ansatz", () => {
    const kurz = (mehr: Partial<PrivatanteilEingabe>, o = uebersicht({ hasAsset: true })) => sonderfaelleKurz(eingabe(mehr), o).replaceAll("\u00a0", " ");
    expect(kurz({})).toBe("");
    expect(kurz({ costs: { leasingWithVat: "300", leasingWithoutVat: "abc" } })).toBe("Leasingraten 300,00 €");
    expect(kurz({ costShare: 2_500, costs: { leasingWithoutVat: "300" } })).toBe("Leasingraten 300,00 €, Zu einem Viertel");
    expect(kurz({ month: 45 }, uebersicht({ postings: [gebucht(41, { leasingWithVat: 30_000 })] }))).toBe("Leasingraten 300,00 €");
  });
});

describe("privatanteilFehler", () => {
  const offen = (e: PrivatanteilEingabe, o: PrivateUseOverview) =>
    Object.entries(privatanteilFehler(e, o))
      .filter(([, fehler]) => fehler !== null)
      .map(([feld]) => feld);

  it("nimmt leere Kostenfelder an und lehnt Text und negative Beträge ab", () => {
    expect(offen(eingabe(), uebersicht())).toEqual([]);
    expect(offen(eingabe({ costs: { runningWithVat: "abc", leasingWithoutVat: "-5" } }), uebersicht())).toEqual(["runningWithVat", "leasingWithoutVat"]);
  });

  it("verlangt die Herkunft der Kosten", () => {
    expect(offen(eingabe({ note: "  " }), uebersicht())).toEqual(["note"]);
  });

  it("fragt nach der Vorsteuer beim Kauf nur mit Anlage und Umsatzsteuer", () => {
    expect(offen(eingabe(), uebersicht({ hasAsset: true }))).toEqual(["inputVat"]);
    expect(offen(eingabe(), uebersicht({ hasAsset: true, withVat: false }))).toEqual([]);
  });

  it("verlangt in der GbR einen Gesellschafter", () => {
    const gbrPartners = [{ number: 1, name: "Testperson A" }];
    expect(offen(eingabe(), uebersicht({ gbrPartners }))).toEqual(["partner"]);
    expect(offen(eingabe({ gbrPartnerNumber: 1 }), uebersicht({ gbrPartners }))).toEqual([]);
  });
});

describe("was an den Server geht", () => {
  it("rechnet Kosten in Cent um, leer als 0, und fragt ohne Anlage nicht nach Vorsteuer", () => {
    const e = eingabe({ month: 41, inputVat: true, costs: { runningWithVat: "1.480,50", leasingWithoutVat: "99" } });
    expect(privatanteilRechnung("kombi", e, uebersicht())).toEqual({
      vehicleId: "kombi",
      year: 2026,
      month: 41,
      costs: { runningWithVat: 148_050, runningWithoutVat: 0, leasingWithVat: 0, leasingWithoutVat: 9_900 },
      costShare: 10_000,
      inputVat: false,
    });
  });

  it("schickt den Gesellschafter nur in der GbR mit", () => {
    const e = eingabe({ gbrPartnerNumber: 2, note: " Kontenliste " });
    const shown = { withdrawal: 20_000, vatBase: 20_000, vat: 3_800 };
    expect(privatanteilBuchung("kombi", e, uebersicht(), shown)).not.toHaveProperty("gbrPartnerNumber");
    expect(privatanteilBuchung("kombi", e, uebersicht({ gbrPartners: [{ number: 2, name: "Testperson B" }] }), shown)).toMatchObject({
      gbrPartnerNumber: 2,
      note: "Kontenliste",
      shown,
    });
  });
});

const plan = (mehr: Partial<PrivateUsePlan> = {}): PrivateUsePlan => ({
  date: "2026-03-31",
  km: { business: 8_000, total: 10_000, unrecorded: 0, commute: 0 },
  coverage: { startsLate: null, endsEarly: null },
  depreciation: 0,
  acquisition: 0,
  use: { withdrawal: 130_000, vatBase: 116_000, vat: 22_040 },
  booked: null,
  posting: { withdrawal: 130_000, vatBase: 116_000, vat: 22_040 },
  lines: [],
  reported: false,
  ...mehr,
});
const zeilen = (fakten: ReturnType<typeof vorschauFakten>) => fakten.map(({ label, value }) => `${label}: ${value}`.replaceAll("\u00a0", " "));

describe("Rückfragen", () => {
  it("nennt Zeitraum, Gesellschafter, Kilometer und Beträge, null Beträge nicht", () => {
    expect(zeilen(vorschauFakten({ year: 2026, month: 41 }, plan(), "Testperson A"))).toEqual([
      "Zeitraum: 1. Quartal 2026",
      "Gesellschafter: Testperson A",
      "Private Kilometer: 2.000 km von 10.000 km",
      "Entnahme: 1.300,00 €",
      "Bemessungsgrundlage: 1.160,00 €",
      "Umsatzsteuer 19 %: 220,40 €",
      "Wird gebucht: 1.520,40 €",
    ]);
  });

  it("zeigt beim Jahr, was schon gebucht ist, und nennt eine Überzahlung beim Namen", () => {
    const jahr = plan({
      date: "2026-12-31",
      booked: { withdrawal: 200_000, vatBase: 0, vat: 0 },
      use: { withdrawal: 150_000, vatBase: 0, vat: 0 },
      posting: { withdrawal: -50_000, vatBase: 0, vat: 0 },
    });
    expect(zeilen(vorschauFakten({ year: 2026, month: 45 }, jahr)).slice(-3)).toEqual([
      "Entnahme: 1.500,00 €",
      "Schon gebucht: 2.000,00 €",
      "Wird gebucht: -500,00 €",
    ]);
    expect(vorschauHinweise(jahr, true)).toEqual(["Bisher ist zu viel gebucht. Haben nimmt den Unterschied zum 31.12.2026 aus den Privatentnahmen zurück."]);
  });

  it("weist auf gemeldete Zeiträume, Lücken, Wege zur Betriebsstätte und die fehlende Anlage hin", () => {
    const hinweise = vorschauHinweise(plan({ reported: true, km: { business: 30, total: 100, unrecorded: 40, commute: 12 } }), false);
    expect(hinweise).toHaveLength(5);
    expect(hinweise[0]).toContain("Kennzahl 81");
    expect(hinweise[1]).toContain("berichtigte Meldung");
    expect(hinweise[2]).toContain("ohne Aufzeichnung zählen als privat");
    expect(hinweise[3]).toMatch(/^12\skm Wege zur Betriebsstätte zählen als betrieblich\. .*nicht abziehbar/);
    expect(hinweise[4]).toContain("keiner Anlage verknüpft");
  });

  it("sagt, wenn das Fahrtenbuch den Zeitraum nicht abdeckt", () => {
    const hinweise = vorschauHinweise(plan({ coverage: { startsLate: "2026-02-10", endsEarly: "2026-03-05" } }), true);
    expect(hinweise).toHaveLength(3);
    expect(hinweise[1]).toMatch(/^Das Fahrtenbuch beginnt erst am 10\.02\.2026\./);
    expect(hinweise[2]).toMatch(/^Der letzte Eintrag ist vom 05\.03\.2026\./);
  });

  it("nennt den Zeitraum im Satz", () => {
    expect(privatanteilFuer({ year: 2026, month: 3 })).toBe("Privatanteil für März 2026");
    expect(privatanteilFuer({ year: 2026, month: 45 })).toBe("Privatanteil für das Jahr 2026");
  });

  it("nennt beim Storno dasselbe wie die Zeile", () => {
    expect(zeilen(stornoFakten(gebucht(45, { partner: "Testperson B" })))).toEqual([
      "Zeitraum: Jahr 2026",
      "Gesellschafter: Testperson B",
      "Private Kilometer: 200 km von 1.000 km",
      "Entnahme: 100,00 €",
      "Umsatzsteuer: 15,20 €",
      "Gebucht: 115,20 €",
    ]);
  });
});
