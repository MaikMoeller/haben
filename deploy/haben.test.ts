import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HABEN = fileURLToPath(new URL("./haben.sh", import.meta.url));
const CLI = "/app/apps/web/.output/haben-cli.js";
const EXPORT = "/app/apps/web/src/server/modules/archiv/vollexport-cli.ts";

// deploy/haben.sh mit einem bun, das nur seine Argumente mitschreibt, eins je Zeile
describe("deploy/haben.sh", () => {
  let ordner: string;
  beforeEach(() => {
    ordner = mkdtempSync(join(tmpdir(), "haben-befehl-"));
    writeFileSync(join(ordner, "bun"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${ordner}/argumente"\nexit 7\n`);
    chmodSync(join(ordner, "bun"), 0o755);
  });
  afterEach(() => rmSync(ordner, { recursive: true, force: true }));

  const starten = (argumente: string[]) => {
    const { status } = spawnSync("sh", [HABEN, ...argumente], { env: { PATH: `${ordner}:/usr/bin:/bin` } });
    return { status, argumente: readFileSync(join(ordner, "argumente"), "utf8").split("\n").slice(0, -1) };
  };

  it("leitet export mit unveränderten Argumenten an den Vollexport und gibt dessen Exit-Code weiter", () => {
    expect(starten(["export", "/mein ordner/*", "--jahr", "2025"])).toEqual({ status: 7, argumente: [EXPORT, "/mein ordner/*", "--jahr", "2025"] });
    expect(starten(["export"])).toEqual({ status: 7, argumente: [EXPORT] });
  });

  it.each([[[]], [["status", "--json"]], [["--help"]], [["eric", "pruefen"]], [["status", "export"]]])("gibt %j an haben-cli.js", (argumente) => {
    expect(starten(argumente)).toEqual({ status: 7, argumente: [CLI, ...argumente] });
  });
});
