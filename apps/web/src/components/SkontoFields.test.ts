import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseSkontoRows, SkontoFields, toSkontoRows } from "./SkontoFields.tsx";

describe("Skontostufen im Formular", () => {
  it("zeigt Sätze mit Komma und lässt nur ,00 weg", () => {
    const rows = toSkontoRows([
      { days: 10, percent: 200 },
      { days: 14, percent: 250 },
    ]);
    expect(rows.map((r) => [r.percent, r.days])).toEqual([
      ["2", "10"],
      ["2,50", "14"],
    ]);
  });

  it("liest die Zeilen wieder als Basispunkte", () => {
    expect(parseSkontoRows(toSkontoRows([{ days: 14, percent: 250 }]))).toEqual({ stufen: [{ days: 14, percent: 250 }], valid: true });
  });
});

describe("Skontostufe hinzufügen bei der Höchstzahl (#2233)", () => {
  const html = (stufen: number) =>
    renderToStaticMarkup(
      createElement(SkontoFields, {
        id: "skonto",
        rows: toSkontoRows(Array.from({ length: stufen }, (_, i) => ({ days: 7 + i, percent: 200 }))),
        onChange: () => undefined,
      }),
    );

  it("bei 3 Stufen fehlt der Knopf, an seiner Stelle steht die Grenze", () => {
    expect(html(3)).not.toContain("Skontostufe hinzufügen");
    expect(html(3)).toContain(">Höchstens 3 Skontostufen.</p>");
  });

  it("darunter steht der Knopf, ohne den Satz", () => {
    expect(html(2)).toContain("Skontostufe hinzufügen</button>");
    expect(html(2)).not.toContain("Höchstens 3 Skontostufen.");
  });
});

describe("Meldung zu lesbaren Stufen (#1664)", () => {
  const html = (percent: string, days = "7", zweite = "1") =>
    renderToStaticMarkup(
      createElement(SkontoFields, {
        id: "skonto",
        rows: [
          { key: "a", percent, days },
          { key: "b", percent: zweite, days: zweite && "14" },
        ],
        onChange: () => undefined,
        problem: "Mit einer Kaution geht kein Skonto.",
      }),
    );
  const ungueltig = (text: string) => text.match(/<input[^>]*aria-invalid="true"[^>]*>/g) ?? [];

  it("trägt der erste Satz, damit Speichern den Fokus dorthin setzt", () => {
    const felder = ungueltig(html("2"));
    expect(felder).toHaveLength(1);
    expect(felder[0]).toContain('aria-describedby="skonto-problem"');
  });

  it("trägt neben einer leeren Zeile die erste ausgefüllte", () => {
    const felder = ungueltig(html("", ""));
    expect(felder).toHaveLength(1);
    expect(felder[0]).toContain('value="1"');
    expect(ungueltig(html("2", "7", ""))).toHaveLength(1);
  });

  it("bleibt bei einem unlesbaren Satz an diesem", () => {
    const felder = ungueltig(html("abc"));
    expect(felder).toHaveLength(1);
    expect(felder[0]).toContain('value="abc"');
  });
});
