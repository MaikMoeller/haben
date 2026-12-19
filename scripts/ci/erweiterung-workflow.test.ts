import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Schritt {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
}

const workflow = () =>
  Bun.YAML.parse(readFileSync(new URL("../../.github/workflows/erweiterung.yml", import.meta.url), "utf8")) as {
    jobs: Record<string, { steps: Schritt[] }>;
  };

// Lädt Pakete aus der Registry, wie sie gerade dort liegen, ohne bun.lock: bunx, npx, pnpm dlx, npm exec
const OHNE_LOCKFILE = /(^|[\s;&|(])(bunx|bun x|npx|pnpm dlx|npm exec)\s/m;

// Der Schritt läuft nur im Pull Request, nie im Lauf auf einem Tag (workflow_call aus release.yml und erweiterung-stores.yml)
const nurImPullRequest = (schritt: Schritt) => /^\s*(\$\{\{\s*)?github\.event_name\s*==\s*'pull_request'(\s*\}\})?\s*$/.test(schritt.if ?? "");

describe("Workflow Erweiterung", () => {
  // Auf einem Tag kommen die ZIPs dieses Jobs ans GitHub-Release und in Chrome Web Store, Mozilla Add-ons und Edge
  // Add-ons, wo die Erweiterung auf den Steuerformularen von Mein ELSTER läuft. Ein Paket, das erst zur Laufzeit ohne
  // Lockfile aus der Registry kommt, samt seinen Abhängigkeiten mit Bereichen wie ^1.2.0, läuft im selben Job und kann die
  // ZIPs in $RUNNER_TEMP vor dem Hochladen austauschen: Eine kompromittierte Version irgendwo im Baum genügt.
  it("lässt im Lauf auf einem Tag kein Paket ohne Lockfile an die ZIPs für Release und Stores", () => {
    const { paket } = workflow().jobs;
    const imRelease = (paket?.steps ?? []).filter((s) => s.run && OHNE_LOCKFILE.test(s.run) && !nurImPullRequest(s)).map((s) => s.name ?? s.run);
    expect(imRelease).toEqual([]);
  });
});
