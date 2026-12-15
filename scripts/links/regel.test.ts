import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

/*
 * Die Regel steht in neuer-tab-nur-ueber-baustein.grit und läuft mit `bun run lint` (biome.jsonc, plugins). Hier wird sie an
 * kleinen Beispielen geprüft: Biome liest die Datei im Repo, weil es Plugins nur dort mit der Konfiguration lädt.
 */

const root = fileURLToPath(new URL("../..", import.meta.url));
const probe = fileURLToPath(new URL(`zz-probe-${process.pid}.tsx`, import.meta.url));

afterAll(() => rmSync(probe, { force: true }));

/** Biome liefert die Meldung als JSON ohne die Zeilenumbrüche der Terminalausgabe. */
function findings(source: string): { summary: { errors: number }; diagnostics: { message: string }[] } {
  writeFileSync(probe, `export const A = () => (\n  <>\n    ${source}\n  </>\n);\n`);
  const result = spawnSync("bun", ["--bun", "biome", "lint", "--only=plugin", "--reporter=json", probe], { cwd: root, encoding: "utf8", timeout: 60_000 });
  return JSON.parse(result.stdout);
}

describe("Links in einen neuen Tab nur über NewTabLink", () => {
  it.each([
    ['<a href="https://haben.app/" target="_blank" rel="noreferrer">Doku</a>', "Link mit Inhalt"],
    ["<a href={url} target='_blank' />", "einfache Anführungszeichen, selbstschließend"],
    ['<a href={url} target={"_blank"}>Doku</a>', "als Ausdruck"],
    ['<a\n      href={url}\n      target="_blank"\n      rel="noreferrer"\n    >\n      Doku\n    </a>', "Attribute über mehrere Zeilen"],
    ['<Link to="/kontakte/$id" params={{ id }} target="_blank">Kontakt</Link>', "Link des Routers"],
    ['<form target="_blank" noValidate />', "Formular"],
  ])("meldet %s (%s)", (source) => {
    const result = findings(source);
    expect(result.summary.errors).toBe(1);
    expect(result.diagnostics[0]?.message).toContain("NewTabLink");
    expect(result.diagnostics[0]?.message).not.toMatch(/[\r\n\t]/);
  });

  it.each([
    ['<NewTabLink href="https://haben.app/">Doku</NewTabLink>', "über den Baustein"],
    ['<a href="/rechnungen">Rechnungen</a>', "Link im selben Tab"],
    ['<a href={url} target="_self">Doku</a>', "anderes Ziel"],
    ['<p>target="_blank" steht nur im Text</p>', "nur im Inhalt"],
    ['<button type="button" data-target="_blank">Ziel</button>', "Datenattribut mit target im Namen"],
    ["<a href={url} title=\"target='_blank'\">Doku</a>", "target nur im Wert eines anderen Attributs"],
  ])("lässt %s zu (%s)", (source) => {
    expect(findings(source).summary.errors).toBe(0);
  });
});
