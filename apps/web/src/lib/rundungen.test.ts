import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const QUELLE = new URL("../", import.meta.url);

// Auch einzelne und logische Ecken, im Stylesheet wie im style-Objekt von React.
const RUNDUNG = /\bborder(?:-?(?:top|bottom|start|end)-?(?:left|right|start|end))?-?radius\b["']?\s*:\s*["'`]?([^;},"'`]+)/gi;

function festeRundungen(text: string) {
  const funde: string[] = [];
  for (const treffer of text.matchAll(RUNDUNG)) {
    const wert = treffer[1]!.trim();
    // 0 für gemeinsame Kanten, bis 3px für feine Details, 50% für Kreise und 999px für Pillen.
    // Der Filter-Chip ist bei 36px Höhe eine Pille, bleibt bei mehrzeiligem Text aber bei 18px.
    if (wert === "18px" && /(?:^|[{}])\s*\.chip\s*\{[^{}]*$/.test(text.slice(0, treffer.index))) continue;
    const teile = wert
      .replace(/calc\(var\(--(?:card|control|item|small)-radius\) \* [\d.]+(?: \/ \d+)?\)/g, "0")
      .replace(/var\(--(?:(?:card|control|item|small|sheet)-radius|card-radius-inner)\)/g, "0")
      .split(/\s+/);
    if (!teile.every((teil) => /^(?:[0-3](?:px)?|50%|999px)$/.test(teil))) {
      funde.push(`${text.slice(0, treffer.index).split("\n").length}: ${treffer[0].trim()}`);
    }
  }
  return funde;
}

it("Rundungen in CSS und Inline-Styles folgen ihrer Rolle (#3280)", () => {
  const dateien = readdirSync(QUELLE, { recursive: true, encoding: "utf8" }).filter((pfad) => /\.(?:css|tsx?)$/.test(pfad) && !/\.test\.tsx?$/.test(pfad));
  expect(dateien).toContain("styles.css");
  expect(dateien.some((datei) => datei.endsWith(".tsx"))).toBe(true);
  const funde = dateien.flatMap((pfad) => {
    const text = readFileSync(new URL(pfad, QUELLE), "utf8").replace(/\/\*[\s\S]*?\*\//g, (kommentar) => kommentar.replace(/[^\n]/g, " "));
    return festeRundungen(text).map((fund) => `${pfad}:${fund}`);
  });
  expect(funde).toEqual([]);
});

it("meldet auch eine feste Ecke neben einer variablen und Zahlen in React", () => {
  expect(festeRundungen(".neu { border-radius: var(--control-radius) 0\n 0 8px; border-end-end-radius: 1rem }")).toHaveLength(2);
  expect(festeRundungen('style={{ borderRadius: 10, borderTopLeftRadius: "4px" }}')).toHaveLength(2);
});
