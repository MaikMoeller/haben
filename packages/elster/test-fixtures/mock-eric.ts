import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const fixtures = fileURLToPath(new URL("./", import.meta.url));

/** Übersetzt den ERiC-Nachbau der Hauptversion major nach <home>/lib; ohne C-Compiler undefined */
export function compileMockEric(major: number): string | undefined {
  const home = mkdtempSync(join(tmpdir(), "haben-mock-eric-"));
  mkdirSync(join(home, "lib"));
  try {
    execFileSync("cc", ["-shared", "-fPIC", `-DERIC_MAJOR=${major}`, "-o", join(home, "lib/libericapi.so"), join(fixtures, "mock-eric.c")], {
      stdio: "ignore",
    });
    execFileSync("cc", ["-shared", "-fPIC", "-o", join(home, "lib/libotto.so"), join(fixtures, "mock-otto.c")], {
      stdio: "ignore",
    });
    return home;
  } catch {
    rmSync(home, { recursive: true, force: true });
    return undefined;
  }
}
