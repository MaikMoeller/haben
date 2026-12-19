import { describe, expect, it } from "vitest";
import type { MocoCompany, MocoProject, MocoRecurringExpense } from "./types.ts";
import { isMocoRecurringEnded, mapMocoRecurring } from "./vorlagen.ts";

// Felder wie in der API-Doku von MOCO (project_recurring_expenses, projects, companies); Namen und Beträge erfunden
const leistung = (fields: Partial<MocoRecurringExpense> = {}): MocoRecurringExpense => ({
  id: 47266,
  start_date: "2026-07-01",
  finish_date: null,
  recur_next_date: "2027-01-01",
  period: "monthly",
  title: "Hosting XS",
  description: "<div>Hosting, Monitoring und Backup</div>",
  quantity: 1,
  unit: "Monat",
  unit_price: 29,
  currency: "EUR",
  billable: true,
  service_period_direction: "forward",
  project: { id: 1234, name: "Betreuung" },
  ...fields,
});

const projekt = (fields: Partial<MocoProject> = {}): MocoProject => ({
  id: 1234,
  identifier: "P001",
  name: "Betreuung",
  currency: "EUR",
  fixed_price: false,
  active: true,
  customer: { id: 760, name: "Beispiel AG" },
  ...fields,
});

const firma = (vat: MocoCompany["customer_vat"] = { tax: 19, reverse_charge: false, intra_eu: false }): MocoCompany => ({
  id: 760,
  type: "customer",
  name: "Beispiel AG",
  customer_vat: vat,
});

const map = (expenses: MocoRecurringExpense[], options: { project?: MocoProject; company?: MocoCompany; today?: string } = {}) =>
  mapMocoRecurring(
    expenses,
    new Map([["1234", options.project ?? projekt()]]),
    new Map([["760", options.company ?? firma()]]),
    ["Monat"],
    options.today ?? "2026-12-15",
  );

describe("mapMocoRecurring", () => {
  it("bündelt die Zusatzleistungen eines Projekts mit gleichem Intervall und Termin zu einer Vorlage", () => {
    const [group, ...rest] = map([leistung(), leistung({ id: 47267, title: "Wartung", unit_price: "120.5", quantity: 2, description: null })]);
    expect(rest).toEqual([]);
    expect(group).toMatchObject({ ok: true, mocoIds: ["47266", "47267"], customerId: "760", label: "Betreuung (P001)" });
    if (!group?.ok) return;
    expect(group.template).toMatchObject({
      name: "Betreuung (P001)",
      recurrence: "P1M",
      nextDate: "2027-01-01",
      anchorDay: 1,
      endDate: null,
      taxTreatment: "regulaer",
      priceMode: "netto",
      servicePeriod: "laufend",
      lines: [
        { description: "Hosting XS", detail: "Hosting, Monitoring und Backup", quantity: 1000, unit: "Monat", unitPrice: 2900, taxRate: 1900 },
        { description: "Wartung", detail: "", quantity: 2000, unit: "Monat", unitPrice: 12_050, taxRate: 1900 },
      ],
    });
  });

  it("legt verschiedene Intervalle, Leistungszeiträume oder Termine eines Projekts als eigene Vorlagen an", () => {
    const groups = map([
      leistung(),
      leistung({ id: 2, period: "annual" }),
      leistung({ id: 3, service_period_direction: "backward" }),
      leistung({ id: 4, recur_next_date: "2027-02-01" }),
    ]);
    expect(groups.map((g) => g.mocoIds)).toEqual([["47266"], ["2"], ["3"], ["4"]]);
    expect(groups.map((g) => g.ok && g.template.recurrence)).toEqual(["P1M", "P1Y", "P1M", "P1M"]);
    expect(groups.map((g) => g.ok && g.template.servicePeriod)).toEqual(["laufend", "laufend", "vorher", "laufend"]);
  });

  it("übernimmt jedes Intervall von MOCO", () => {
    const periods = ["weekly", "biweekly", "monthly", "quarterly", "biannual", "annual"];
    const groups = map(periods.map((period, i) => leistung({ id: i, period })));
    expect(groups.map((g) => g.ok && g.template.recurrence)).toEqual(["P1W", "P2W", "P1M", "P3M", "P6M", "P1Y"]);
  });

  it("setzt bei Monaten ohne Termin am Monatsersten keinen Leistungszeitraum und nennt das", () => {
    const [group] = map([leistung({ start_date: "2026-07-15", recur_next_date: "2027-01-15" })]);
    expect(group?.ok && group.template.servicePeriod).toBe("keiner");
    expect(group?.ok && group.template.anchorDay).toBe(15);
    expect(group?.ok && group.hints.join(" ")).toContain("nicht am Monatsersten");
  });

  it("übernimmt den Leistungszeitraum bei Wochen an jedem Wochentag", () => {
    const [group] = map([leistung({ period: "weekly", start_date: "2026-12-16", recur_next_date: "2026-12-23", service_period_direction: "backward" })]);
    expect(group?.ok && group.template.servicePeriod).toBe("vorher");
  });

  it("ohne Richtung kein Leistungszeitraum", () => {
    const [group] = map([leistung({ service_period_direction: "none" })]);
    expect(group?.ok && group.template.servicePeriod).toBe("keiner");
  });

  it("nimmt bei einem Termin in der Vergangenheit den ersten ab heute, mit dem Tag des Starts als Ankertag", () => {
    const [group] = map([leistung({ start_date: "2026-01-31", recur_next_date: "2026-11-30" })], { today: "2026-12-15" });
    expect(group?.ok && group.template).toMatchObject({ nextDate: "2026-12-31", anchorDay: 31 });
    expect(group?.ok && group.hints.join(" ")).toContain("erste Termin ab heute");
  });

  it("übernimmt das Enddatum, bei verschiedenen das letzte mit Hinweis", () => {
    const [group] = map([leistung({ finish_date: "2027-06-30" }), leistung({ id: 2, finish_date: "2027-12-31" })]);
    expect(group?.ok && group.template.endDate).toBe("2027-12-31");
    expect(group?.ok && group.hints.join(" ")).toContain("verschiedenen Tagen");
    const [open] = map([leistung({ finish_date: "2027-06-30" }), leistung({ id: 2 })]);
    expect(open?.ok && open.template.endDate).toBeNull();
  });

  it("lässt beendete Zusatzleistungen weg", () => {
    expect(map([leistung({ finish_date: "2026-11-30" }), leistung({ id: 2, recur_next_date: null })])).toEqual([]);
  });

  it("lässt eine Zusatzleistung weg, deren erster Termin ab heute nach ihrem Ende liegt", () => {
    // Nächster Termin in MOCO 01.12., heute der 15.: der erste ab heute wäre der 01.01., MOCO endet am 20.12.
    const ended = leistung({ recur_next_date: "2026-12-01", finish_date: "2026-12-20" });
    expect(isMocoRecurringEnded(ended, "2026-12-15")).toBe(true);
    expect(map([ended])).toEqual([]);
  });

  it("nennt nicht abrechenbare Zusatzleistungen einzeln und bündelt die übrigen", () => {
    const groups = map([leistung(), leistung({ id: 2, billable: false, title: "Interne Pflege" })]);
    expect(groups).toEqual([
      { ok: false, mocoIds: ["2"], label: "Betreuung (P001)", reason: "Zusatzleistung „Interne Pflege“ ist nicht abrechenbar." },
      expect.objectContaining({ ok: true, mocoIds: ["47266"] }),
    ]);
  });

  it("nimmt den Steuersatz vom Kunden, 7 und 0 % ebenso", () => {
    const [seven] = map([leistung()], { company: firma({ tax: "7.0", reverse_charge: false, intra_eu: false }) });
    expect(seven?.ok && seven.template.lines[0]?.taxRate).toBe(700);
    const [zero] = map([leistung()], { company: firma({ tax: 0, reverse_charge: false, intra_eu: false }) });
    expect(zero?.ok && zero.template.lines[0]?.taxRate).toBe(0);
    expect(zero?.ok && zero.hints).toContainEqual(expect.stringContaining("steuerfrei oder nicht steuerbar"));
    expect(seven?.ok && seven.hints.some((h) => h.includes("nicht steuerbar"))).toBe(false);
  });

  it.each([
    ["Reverse Charge", firma({ tax: 0, reverse_charge: true, intra_eu: false }), "Reverse Charge"],
    ["innergemeinschaftlich", firma({ tax: 0, reverse_charge: false, intra_eu: true }), "Reverse Charge oder innergemeinschaftlich"],
    ["anderer Satz", firma({ tax: 16, reverse_charge: false, intra_eu: false }), "Steuersatz 16 %"],
    ["ohne Angabe", firma(null), "keinen Steuersatz"],
  ])("übernimmt keine Vorlage bei %s", (_, company, reason) => {
    const [group] = map([leistung()], { company });
    expect(group).toMatchObject({ ok: false, mocoIds: ["47266"] });
    expect(group?.ok === false && group.reason).toContain(reason);
  });

  it("übernimmt keine Vorlage in Fremdwährung, mit unbekanntem Intervall, ohne Projekt oder Kunden", () => {
    const reason = (groups: ReturnType<typeof map>) => (groups[0]?.ok === false ? groups[0].reason : "");
    expect(reason(map([leistung({ currency: "CHF" })]))).toContain("Währung CHF");
    expect(reason(map([leistung({ period: "daily" })]))).toContain("Intervall „daily“");
    expect(reason(map([leistung({ project: { id: 99, name: "Fremd" } })]))).toContain("Projekt in MOCO nicht gefunden");
    expect(reason(map([leistung()], { project: projekt({ customer: null }) }))).toContain("keinen Kunden");
  });

  it("nennt eine unbekannte Einheit und Bruchteile von Cent", () => {
    const [group] = map([leistung({ unit: "Server", unit_price: 29.995 })]);
    expect(group?.ok && group.template.lines[0]).toMatchObject({ unit: "Stk.", unitPrice: 3000 });
    expect(group?.ok && group.hints.join(" ")).toContain("Einheit „Server“");
    expect(group?.ok && group.hints.join(" ")).toContain("Bruchteile von Cent");
  });
});
