import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pruefeVolume } from "./volume.ts";

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "haben-db-"));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

it("erkennt ein frisches Volume mit lost+found und wartet auf die ausdrückliche Initialisierung", () => {
  mkdirSync(join(base, "lost+found"));
  expect(pruefeVolume(base).neu).toBe(true);
  expect(readdirSync(base)).toEqual(["lost+found"]);
});

it.each(["19", "PG_VERSION", ".angefangen"])("überdeckt keinen bestehenden Datenbestand mit %s", (name) => {
  writeFileSync(join(base, name), "Probe");
  expect(() => pruefeVolume(base)).toThrow("Vorhandener Datenbestand");
  expect(readdirSync(base)).toEqual([name]);
});

it("erkennt eine unvollständige Einrichtung und legt kein neues Abbild darüber", () => {
  mkdirSync(join(base, ".haben-luks"));
  expect(() => pruefeVolume(base)).toThrow();
  expect(readdirSync(join(base, ".haben-luks"))).toEqual([]);
});

it("folgt keinem fremden Pfad für das Abbild", () => {
  const ordner = join(base, ".haben-luks");
  mkdirSync(ordner);
  symlinkSync("/dev/null", join(ordner, "postgres.luks"));
  expect(() => pruefeVolume(base)).toThrow("Unerwarteter Pfad");
});

function volumeMitSchluesselplaetzen(size: number) {
  const { ziel, datei, plaetze } = pruefeVolume(base);
  mkdirSync(ziel, { recursive: true });
  writeFileSync(datei, "");
  writeFileSync(plaetze, Buffer.alloc(size));
}

it.each([0, 8193])("lehnt ungültige Schlüsselplätze mit %i Bytes schon vor dem Öffnen ab", (size) => {
  volumeMitSchluesselplaetzen(size);
  expect(() => pruefeVolume(base)).toThrow("Ungültige Größe der Schlüsselplätze");
});

const uuid = "00000000-0000-0000-0000-000000000001";
const schliessen = vi.fn();
let info: { status: number | null; error?: Error };
let abhaengigkeiten: string;

vi.mock("node:child_process", () => ({
  spawnSync: () => info,
  execFileSync(name: string, args: string[]) {
    if (name === "cryptsetup" && args[0] === "luksUUID") return uuid;
    if (name === "cryptsetup" && args[0] === "close") {
      schliessen(args[1]);
      return "";
    }
    if (name === "losetup") return "7:0\n";
    if (name === "dmsetup" && args[0] === "deps") return abhaengigkeiten;
    throw new Error(`Unerwarteter Aufruf von ${name}`);
  },
}));

describe("Wiederanlauf mit verschlüsseltem Volume", () => {
  beforeEach(() => {
    volumeMitSchluesselplaetzen(32);
    schliessen.mockClear();
    info = { status: 0 };
    abhaengigkeiten = "1 dependencies\t: (7, 0)\n";
  });

  it.each([{ status: null, error: new Error("ENOENT") }, { status: null }])("bricht ab, wenn dmsetup fehlt oder abbricht (%j)", (ergebnis) => {
    info = ergebnis;
    expect(() => pruefeVolume(base)).toThrow("Gerätezuordnung");
    expect(schliessen).not.toHaveBeenCalled();
  });

  it("lässt ein Volume ohne offene Zuordnung zum Entsperren zu", () => {
    info = { status: 1 };
    expect(pruefeVolume(base).neu).toBe(false);
    expect(schliessen).not.toHaveBeenCalled();
  });

  it.each(["\t", " "])("schließt die Zuordnung zum eigenen Loop-Gerät mit Trennzeichen %j", (trenner) => {
    abhaengigkeiten = `1 dependencies${trenner}: (7, 0)\n`;
    expect(pruefeVolume(base).neu).toBe(false);
    expect(schliessen).toHaveBeenCalledExactlyOnceWith(`haben-${uuid}`);
  });

  it.each(["1 dependencies\t: (7, 1)", "2 dependencies\t: (7, 0) (7, 1)", ""])("schließt keine fremde oder unklare Zuordnung (%j)", (ausgabe) => {
    abhaengigkeiten = ausgabe;
    expect(() => pruefeVolume(base)).toThrow("Zuordnung prüfen");
    expect(schliessen).not.toHaveBeenCalled();
  });
});
