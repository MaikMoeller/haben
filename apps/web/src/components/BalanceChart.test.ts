import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, test, vi } from "vitest";
import { BalanceChart, grenzeLabelSeite, monthTicks, standAm, zeitTicks } from "./BalanceChart.tsx";

// Breite des Diagramms: im Browser gemessen, beim Rendern auf dem Server 720
const breite = vi.hoisted(() => ({ wert: 720 }));
vi.mock("../lib/chart.ts", async (original) => ({ ...(await original<typeof import("../lib/chart.ts")>()), useChartWidth: () => [() => {}, breite.wert] }));

const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

function monthPosition(markup: string, label: string): number {
  const match = markup.match(new RegExp(`<text x="([^"]+)"[^>]*>${label}</text>`));
  if (!match) throw new Error(`Beschriftung ${label} fehlt`);
  return Number(match[1]);
}

/** Kurve von 8.000 € über 4.000 € bis ende, Grenze bei 5.000 € */
const chart = (ende: number) =>
  renderToStaticMarkup(
    createElement(BalanceChart, {
      title: "Liquiditätsvorschau",
      from: "2026-11-20",
      to: "2026-12-20",
      start: 800_000,
      points: [
        { date: "2026-12-01", value: 400_000, label: "Miete" },
        { date: "2026-12-05", value: ende, label: "Zahlung" },
      ],
      grenze: { value: 500_000, label: "Mindestbestand" },
    }),
  );
/** Zahl im Attribut name des Elements mit genau dieser Klasse */
const attr = (svg: string, klasse: string, name: string) =>
  Number(svg.match(new RegExp(`<[a-z]+[^>]*class="${klasse}"[^>]*>`))?.[0].match(new RegExp(` ${name}="([^"]+)"`))?.[1]);

describe("BalanceChart: Grenze (#1381)", () => {
  it("zeichnet die Linie unter der Kurve und die Beschriftung danach, ohne Rand: überlappen sie sich, bleiben beide sichtbar", () => {
    const svg = chart(300_000);
    const linie = svg.indexOf('class="grenze"');
    const kurve = svg.indexOf('class="line-series"');
    expect(linie).toBeGreaterThan(-1);
    expect(linie).toBeLessThan(kurve);
    expect(svg.indexOf("grenze-label")).toBeGreaterThan(kurve);
  });

  it("setzt die Beschriftung unter die Linie, wenn die Kurve am rechten Ende knapp darüber liegt", () => {
    const linie = attr(chart(300_000), "grenze", "y1");
    expect(attr(chart(300_000), "tick grenze-label", "y")).toBeLessThan(linie);
    expect(attr(chart(520_000), "tick grenze-label", "y")).toBeGreaterThan(linie);
  });

  it("bleibt über der Achse der Monate, wenn die Grenze unten auf der Nulllinie liegt (0 €) und die Kurve knapp darüber endet", () => {
    // Am Handy (330 px) 13 Wochen ab 20.11.: „Feb“ (01.02.) steht unter dem rechten Ende der Linie
    breite.wert = 330;
    const svg = renderToStaticMarkup(
      createElement(BalanceChart, {
        title: "Liquiditätsvorschau",
        from: "2026-11-20",
        to: "2027-02-18",
        start: 800_000,
        points: [{ date: "2026-12-01", value: 10_000, label: "Miete" }],
        grenze: { value: 0, label: "Mindestbestand" },
      }),
    );
    breite.wert = 720;
    const nulllinie = attr(svg, "grenze", "y1");
    expect(nulllinie).toBe(attr(svg, "axis-base", "y1"));
    // Die Beschriftung reicht rechtsbündig bis 318, grob 7 px je Zeichen
    expect(Number(svg.match(/<text x="([^"]+)"[^>]*>Feb<\/text>/)?.[1])).toBeGreaterThan(318 - "Mindestbestand".length * 7);
    expect(attr(svg, "tick grenze-label", "y")).toBeLessThanOrEqual(nulllinie);
  });
});

test("Tooltip: Saldo der ersten Buchung des Tages, ohne Buchung der letzte davor, vor allen der Start", () => {
  const points = [
    { date: "2026-12-01", value: 5, label: "a" },
    { date: "2026-12-01", value: 7, label: "b" },
    { date: "2026-12-09", value: 9, label: "c" },
  ];
  expect(["2026-11-30", "2026-12-01", "2026-12-05", "2026-12-09"].map((d) => standAm(1, points, d))).toEqual([1, 5, 7, 9]);
});

describe("BalanceChart: Vergleichskurve (#2539)", () => {
  const punkt = (date: string, value: number) => ({ date, value, label: "Zahlung" });
  const svg = (vergleich?: { points: ReturnType<typeof punkt>[]; name: string; basis: string }) =>
    renderToStaticMarkup(
      createElement(BalanceChart, {
        title: "Liquiditätsvorschau",
        from: "2026-11-20",
        to: "2026-12-20",
        start: 100_000,
        points: [punkt("2026-12-01", 300_000)],
        vergleich,
      }),
    );

  it("ohne sie bleibt es bei einer Kurve ohne Legende", () => {
    expect(svg()).not.toMatch(/line-vergleich|chart-legend/);
    expect(svg()).toContain('aria-label="Liquiditätsvorschau: Saldo von 1.000,00\u00a0€ auf 3.000,00\u00a0€"');
  });

  it("liegt unter der ersten, steht in Legende und Namen und zählt für die Achse mit", () => {
    const mit = svg({ points: [punkt("2026-12-10", -900_000)], name: "Im Szenario", basis: "Ohne Szenario" });
    expect(mit.indexOf("line-vergleich")).toBeGreaterThan(-1);
    expect(mit.indexOf("line-vergleich")).toBeLessThan(mit.indexOf("line-series"));
    expect(mit).toMatch(/Legende.*Ohne Szenario.*Im Szenario/);
    expect(mit).toContain("auf 3.000,00\u00a0€, Im Szenario auf -9.000,00\u00a0€");
    // Unterste Beschriftung der Achse reicht bis unter -9.000 €
    expect(mit).toContain("-10.000 €");
  });

  it("gibt die Vergleichskurve an die Beschriftung der Grenze weiter", () => {
    const markup = renderToStaticMarkup(
      createElement(BalanceChart, {
        title: "Liquiditätsvorschau",
        from: "2026-11-20",
        to: "2026-12-20",
        start: 1_000_000,
        points: [punkt("2026-12-05", 900_000)],
        grenze: { value: 500_000, label: "Mindestbestand" },
        vergleich: { points: [punkt("2026-12-05", 520_000)], name: "Im Szenario", basis: "Ohne Szenario" },
      }),
    );
    // Über der Linie läge die Beschriftung auf der Vergleichskurve, also steht sie darunter
    const linie = Number(/y1="([^"]+)"[^>]*class="grenze"/.exec(markup)![1]);
    const text = Number(/y="([^"]+)"[^>]*class="tick grenze-label"/.exec(markup)![1]);
    expect(text).toBeGreaterThan(linie);
  });

  it("weicht mit der Beschriftung der Grenze auch der Vergleichskurve aus", () => {
    expect(
      grenzeLabelSeite(
        [
          [
            { x: 0, y: 150 },
            { x: 720, y: 150 },
          ],
          [
            { x: 0, y: 95 },
            { x: 720, y: 95 },
          ],
        ],
        600,
        700,
        100,
      ),
    ).toBe("unten");
  });
});

describe("Beschriftung der Grenze: oben oder unten (#1381)", () => {
  // Grenze bei y = 100, Beschriftung von x = 600 bis 700; y wächst nach unten
  const seite = (...stufen: [number, number][]) => grenzeLabelSeite([stufen.map(([x, y]) => ({ x, y }))], 600, 700, 100);

  it("oben, solange die Kurve dort das Band über der Linie frei lässt", () => {
    expect(seite([0, 150], [720, 150])).toBe("oben");
    expect(seite([0, 105], [720, 105])).toBe("oben");
    expect(seite([0, 100], [720, 100])).toBe("oben");
    // Knapp über der Linie, aber nur links der Beschriftung
    expect(seite([0, 95], [500, 95], [500, 150], [720, 150])).toBe("oben");
    // Eine senkrechte Stufe durch das Band zählt nicht
    expect(seite([0, 50], [650, 50], [650, 150], [720, 150])).toBe("oben");
  });

  it("unten, wenn die Kurve dort im Band direkt über der Linie verläuft, auch wenn sie von unten heraufsteigt", () => {
    expect(seite([0, 150], [650, 150], [650, 95], [720, 95])).toBe("unten");
  });

  it("oben, wenn die Kurve dort beide Bänder belegt", () => {
    expect(seite([0, 95], [650, 95], [650, 105], [720, 105])).toBe("oben");
  });
});

test("beschriftet Monate ab dem ersten Monatsersten im sichtbaren Zeitraum", () => {
  const from = "2026-11-28";
  const to = "2027-02-28";
  const markup = renderToStaticMarkup(createElement(BalanceChart, { title: "Test", from, to, start: 0, points: [] }));
  const last = day(to) - 1;
  const expectedDecember = 72 + ((day("2026-12-01") - day(from)) / (last - day(from))) * (720 - 72 - 12);
  const expectedJanuary = 72 + ((day("2027-01-01") - day(from)) / (last - day(from))) * (720 - 72 - 12);

  expect(monthPosition(markup, "Dez")).toBeCloseTo(expectedDecember);
  expect(monthPosition(markup, "Jan")).toBeCloseTo(expectedJanuary);
});

test.each([
  ["mitten im Monat", "2026-11-28", "2027-02-28", ["2026-12-01", "2027-01-01", "2027-02-01"]],
  ["am Monatsersten", "2026-11-01", "2027-02-01", ["2026-11-01", "2026-12-01", "2027-01-01"]],
  ["am 29.", "2026-01-29", "2026-04-01", ["2026-02-01", "2026-03-01"]],
  ["am 30.", "2026-01-30", "2026-04-01", ["2026-02-01", "2026-03-01"]],
  ["am 31.", "2026-01-31", "2026-04-01", ["2026-02-01", "2026-03-01"]],
  ["im Schaltjahr", "2024-01-31", "2024-04-01", ["2024-02-01", "2024-03-01"]],
  ["über den Jahreswechsel", "2026-12-31", "2027-03-01", ["2027-01-01", "2027-02-01"]],
  ["bis unmittelbar vor den Monatsersten", "2026-01-31", "2026-02-01", []],
  ["bis einschließlich eines Monatsersten", "2026-01-31", "2026-02-02", ["2026-02-01"]],
  ["für dreizehn Wochen", "2026-11-28", "2027-02-27", ["2026-12-01", "2027-01-01", "2027-02-01"]],
  ["für sechs Monate", "2026-11-28", "2027-05-28", ["2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01", "2027-04-01", "2027-05-01"]],
  [
    "für zwölf Monate",
    "2026-11-28",
    "2027-11-28",
    [
      "2026-12-01",
      "2027-01-01",
      "2027-02-01",
      "2027-03-01",
      "2027-04-01",
      "2027-05-01",
      "2027-06-01",
      "2027-07-01",
      "2027-08-01",
      "2027-09-01",
      "2027-10-01",
      "2027-11-01",
    ],
  ],
])("ermittelt Monatsanfänge %s", (_name, from, to, expected) => {
  expect(monthTicks(from, to).map((tick) => tick.iso)).toEqual(expected);
});

test("ordnet den Monatsanfängen deutsche Monatsnamen zu", () => {
  expect(monthTicks("2026-11-28", "2027-02-02")).toEqual([
    { iso: "2026-12-01", label: "Dez" },
    { iso: "2027-01-01", label: "Jan" },
    { iso: "2027-02-01", label: "Feb" },
  ]);
});

test("beschriftet je Woche mit dem Datum, wenn im Zeitraum kein Monat beginnt", () => {
  expect(zeitTicks("2026-12-04", "2026-12-25")).toEqual([
    { iso: "2026-12-04", label: "04.12." },
    { iso: "2026-12-11", label: "11.12." },
    { iso: "2026-12-18", label: "18.12." },
  ]);
});

test("richtet Monatsbeschriftungen nahe dem rechten Rand rechtsbündig aus", () => {
  // 13 Wochen ab 03.11.: 01.02. liegt direkt am rechten Plotrand (x = 708 > 720 - 12 - 24)
  const markup = renderToStaticMarkup(createElement(BalanceChart, { title: "Test", from: "2026-11-03", to: "2027-02-02", start: 0, points: [] }));
  const dez = markup.match(/<text[^>]*>Dez<\/text>/)?.[0];
  const feb = markup.match(/<text[^>]*>Feb<\/text>/)?.[0];

  expect(dez).toContain("text-anchor:start");
  expect(feb).toContain("text-anchor:end");
});
