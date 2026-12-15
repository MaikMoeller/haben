import { describe, expect, it } from "vitest";
import { geraeumteStellen, jahresStellen, neueStellen, stellenListe } from "./regel.ts";

const stellen = (code: string) => jahresStellen(code).map((f) => f.stelle);

describe("jahresStellen", () => {
  it("findet Jahresgrenzen aus einem Jahr, mit Zeile", () => {
    const code = [`const von = \`\${jahr}-01-01\`;`, `const bis = \`\${String(year)}-12-31\`;`, 'const ende = jahr + "-12-31";'].join("\n");
    expect(jahresStellen(code)).toEqual([
      { zeile: 1, stelle: `\`\${jahr}-01-01\`` },
      { zeile: 2, stelle: `\`\${String(year)}-12-31\`` },
      { zeile: 3, stelle: 'jahr + "-12-31"' },
    ]);
  });

  it("findet eine Jahresgrenze mit Uhrzeit, aber kein längeres Datum oder Wort", () => {
    expect(stellen(`const t = \`\${y}-01-01T00:00:00Z\`;`)).toEqual([`\`\${y}-01-01\``]);
    expect(stellen(`const a = \`\${y}-01-015\`; const b = \`\${y}-12-31x\`; const c = \`\${y}-01-01-2\`;`)).toEqual([]);
  });

  it("findet eine Jahresgrenze auch als Template ohne Ausdruck", () => {
    expect(jahresStellen("const a = jahr + `-12-31`;").map((f) => f.stelle)).toEqual(["jahr + `-12-31`"]);
  });

  it("findet extract mit dem Feld in Anführungszeichen", () => {
    expect(jahresStellen("const q = sql`select extract('year' from datum) from t`;").map((f) => f.stelle)).toEqual(["extract('year' from datum)"]);
  });

  it("bricht bei Code ab, der sich nicht lesen lässt", () => {
    expect(() => jahresStellen("const = ;", "kaputt.ts")).toThrow("kaputt.ts");
  });

  it("findet das Jahr aus einem Datum: slice(0, 4), getFullYear und SQL", () => {
    const code = [
      "const j = Number(row.date.slice(0, 4));",
      "const k = datum.slice(0,4);",
      "const heute = new Date().getFullYear();",
      "const u = d.getUTCFullYear();",
      `const q = sql\`select 1 where extract(year from \${journalEntries.date}) = \${jahr}\`;`,
      `const r = sql\`date_part('year', je.date) = \${jahr}\`;`,
      'const s = "EXTRACT(YEAR FROM date)::int";',
    ].join("\n");
    expect(stellen(code)).toEqual([
      "row.date.slice(0, 4)",
      "datum.slice(0,4)",
      "new Date().getFullYear()",
      "d.getUTCFullYear()",
      `extract(year from \${journalEntries.date})`,
      "date_part('year', je.date)",
      "EXTRACT(YEAR FROM date)",
    ]);
  });

  it("nimmt SQL bis zur passenden Klammer, auch mit Klammern darin", () => {
    expect(stellen(`sql\`extract(year from coalesce(document_date, (uploaded_at at time zone 'Europe/Berlin')::date)) = \${j}\``)).toEqual([
      "extract(year from coalesce(document_date, (uploaded_at at time zone 'Europe/Berlin')::date))",
    ]);
  });

  it("findet Jahresgrenze und SQL im selben Template einzeln", () => {
    expect(stellen(`sql\`where extract(year from date) = \${j} and date >= \${\`\${j}-01-01\`}\``)).toEqual(["extract(year from date)", `\`\${j}-01-01\``]);
  });

  it("übergeht Kommentare, feste Tage, andere Monatsgrenzen und andere slice-Aufrufe", () => {
    const code = [
      `// datum.slice(0, 4) ergibt das Jahr, \`\${jahr}-01-01\` den Beginn`,
      "/* extract(year from date) */",
      'const stichtag = "2026-12-31";',
      `const halb = \`\${jahr}-06-30\`;`,
      "const monat = datum.slice(0, 7);",
      "const tag = datum.slice(8, 10);",
      `const text = \`Beginn \${name}-01-01x\`;`,
    ].join("\n");
    expect(jahresStellen(code)).toEqual([]);
  });

  it("liest TSX", () => {
    expect(stellen(`const A = () => <span title={datum.slice(0, 4)}>{\`\${jahr}-12-31\`}</span>;`)).toEqual(["datum.slice(0, 4)", `\`\${jahr}-12-31\``]);
  });
});

const fund = (zeile: number, stelle: string) => ({ zeile, stelle });

describe("neueStellen", () => {
  it("meldet Stellen, die eine Datei öfter enthält als die Liste erlaubt, mit Datei und Zeile", () => {
    const funde = { "a.ts": [fund(3, "d.slice(0, 4)"), fund(9, "d.slice(0, 4)")], "b.ts": [fund(1, `\`\${j}-01-01\``)] };
    const erlaubt = { "a.ts": { "d.slice(0, 4)": 1 } };
    expect(neueStellen(funde, erlaubt).map((r) => r.file)).toEqual(["a.ts:3", "a.ts:9", "b.ts:1"]);
    expect(neueStellen(funde, erlaubt)[2]?.message).toContain(`\`\${j}-01-01\``);
  });

  it("meldet nichts, solange jede Stelle in der Liste steht", () => {
    expect(neueStellen({ "a.ts": [fund(3, "d.slice(0, 4)")] }, { "a.ts": { "d.slice(0, 4)": 1 } })).toEqual([]);
  });
});

describe("geraeumteStellen", () => {
  it("nennt Einträge, die seltener oder nicht mehr vorkommen", () => {
    const erlaubt = { "a.ts": { "d.slice(0, 4)": 2 }, "weg.ts": { "x.getFullYear()": 1 } };
    expect(geraeumteStellen({ "a.ts": [fund(3, "d.slice(0, 4)")] }, erlaubt).map((r) => r.file)).toEqual(["a.ts", "weg.ts"]);
  });
});

describe("stellenListe", () => {
  const funde = { "b.ts": [fund(1, "x.getFullYear()")], "a.ts": [fund(2, "d.slice(0, 4)"), fund(5, "d.slice(0, 4)")], "leer.ts": [] };

  it("erfasst alle heutigen Stellen, nach Datei sortiert", () => {
    const liste = stellenListe(funde);
    expect(liste).toEqual({ "a.ts": { "d.slice(0, 4)": 2 }, "b.ts": { "x.getFullYear()": 1 } });
    expect(Object.keys(liste)).toEqual(["a.ts", "b.ts"]);
  });

  it("räumt auf: höchstens die bisherige Anzahl, neue Stellen kommen nicht hinein", () => {
    expect(stellenListe(funde, { "a.ts": { "d.slice(0, 4)": 1 } })).toEqual({ "a.ts": { "d.slice(0, 4)": 1 } });
  });
});
