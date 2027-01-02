import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureLog } from "../log.ts";

const GELESEN = Symbol.for("haben.betreiberVerzeichnis");
const vergessen = () => delete (globalThis as { [GELESEN]?: unknown })[GELESEN];

let ordner: string;

/** Startet das Plugin mit diesem Betreiber-Verzeichnis und gibt die Warnungen im Log zurück */
async function starten(css?: string) {
  if (css !== undefined) writeFileSync(join(ordner, "betreiber.css"), css);
  vi.stubEnv("HABEN_BETREIBER_DIR", ordner);
  // env() liest die Umgebung nur einmal
  vi.resetModules();
  const { default: plugin } = await import("./log.ts");
  const log = captureLog();
  try {
    (plugin as unknown as () => void)();
    return log.lines.filter((zeile) => zeile.level === "warn").map((zeile) => zeile.msg);
  } finally {
    log.restore();
  }
}

describe("Nitro-Plugin log: alte Variablen in betreiber.css (#4540)", () => {
  beforeEach(() => {
    ordner = mkdtempSync(join(tmpdir(), "haben-log-"));
    vergessen();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    vergessen();
    rmSync(ordner, { recursive: true, force: true });
  });

  it("nennt beim Start jeden alten Namen und startet trotzdem", async () => {
    expect(await starten(":root { --ground: #fff; --muted: #777 }")).toEqual([
      "betreiber.css: --ground wirkt nicht mehr und heißt jetzt --background-color.",
      "betreiber.css: --muted wirkt nicht mehr und heißt jetzt --text-subtle.",
    ]);
  });

  it("schweigt bei neuen Namen und ohne betreiber.css", async () => {
    expect(await starten(":root { --background-color: #fff }")).toEqual([]);
    rmSync(join(ordner, "betreiber.css"));
    vergessen();
    expect(await starten()).toEqual([]);
  });
});
