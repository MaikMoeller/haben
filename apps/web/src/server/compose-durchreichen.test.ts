import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Platzhalter von Compose, kein Template-String
const WERT = "$" + "{HABEN_SETUP_CODE:-}";
const root = new URL("../../../../", import.meta.url);

/** Zeilen des Blocks `environment:` im Dienst `app` (eingerückt wie in den mitgelieferten Compose-Dateien) */
function umgebungVonApp(path: string): string[] {
  const zeilen = readFileSync(new URL(path, root), "utf8").split(/\r?\n/);
  const app = zeilen.indexOf("  app:");
  expect(app, `${path}: Dienst app`).toBeGreaterThan(-1);
  const env = zeilen.findIndex((zeile, i) => i > app && zeile === "    environment:");
  expect(env, `${path}: environment von app`).toBeGreaterThan(-1);
  const ende = zeilen.findIndex((zeile, i) => i > env && /^ {0,4}\S/.test(zeile));
  return zeilen.slice(env + 1, ende === -1 ? undefined : ende).map((zeile) => zeile.trim());
}

// Compose nennt jede Variable einzeln; ohne die Zeile erreicht die .env die App nicht (#3207)
describe("Compose reicht HABEN_SETUP_CODE durch", () => {
  it("deploy/compose.yml", () => {
    expect(umgebungVonApp("deploy/compose.yml")).toContain(`HABEN_SETUP_CODE: ${WERT}`);
  });

  it("deploy/coolify/compose.yml", () => {
    expect(umgebungVonApp("deploy/coolify/compose.yml")).toContain(`- HABEN_SETUP_CODE=${WERT}`);
  });
});
