import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startBackupExport } from "./backup.ts";

const konfiguration = vi.hoisted(() => ({ STORAGE_ENCRYPTION_KEY: "" }));
vi.mock("../env.ts", () => ({ env: () => konfiguration }));
vi.mock("../modules/archiv/index.ts", () => ({}));
vi.mock("../sso-mode.ts", () => ({}));

describe("Lokaler Export für den Backup-Dienst", () => {
  let dir: string;
  let privat: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "haben-"));
    privat = join(dir, "privat");
    konfiguration.STORAGE_ENCRYPTION_KEY = "";
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("öffnet bei verschlüsselten Belegen keinen Zugang zu Klartext", () => {
    konfiguration.STORAGE_ENCRYPTION_KEY = "gesetzt";
    expect(startBackupExport(dir)).toBeUndefined();
    expect(existsSync(privat)).toBe(false);
  });

  it("lehnt einen für andere lesbaren Ordner ab", () => {
    mkdirSync(privat);
    chmodSync(privat, 0o755);
    expect(() => startBackupExport(dir)).toThrow("Kein privater Ordner");
  });

  it("folgt keinem Verweis auf einen anderen Ordner", () => {
    symlinkSync(dir, privat);
    expect(() => startBackupExport(dir)).toThrow("Kein privater Ordner");
  });

  it("überschreibt keine fremde Datei", () => {
    mkdirSync(privat, { mode: 0o700 });
    const datei = join(privat, "export.sock");
    writeFileSync(datei, "bleibt");
    expect(() => startBackupExport(dir)).toThrow("Export-Socket belegt");
    expect(readFileSync(datei, "utf8")).toBe("bleibt");
  });
});
