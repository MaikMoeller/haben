import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compileMockEric } from "../test-fixtures/mock-eric.ts";
import { ericPruefungAlsText, pruefeEric, type EricPruefungInput } from "./eric-pruefen.ts";

const JAHR = 2026;
const mockHome = compileMockEric(45);
const kopien: string[] = [];
afterAll(() => {
  for (const dir of [mockHome, ...kopien]) if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Kopie des Nachbaus, auf Wunsch mit dem Prüf-Plugin der UStVA wie im echten Paket (lib/plugins/libcheckUStVA_2026.so) */
function ericHome(mitPlugin: boolean): string {
  const home = mkdtempSync(join(tmpdir(), "haben-eric-pruefen-test-"));
  kopien.push(home);
  cpSync(mockHome!, home, { recursive: true });
  if (mitPlugin) {
    mkdirSync(join(home, "lib/plugins"));
    writeFileSync(join(home, "lib/plugins", `libcheckUStVA_${JAHR}.so`), "");
  }
  return home;
}

const eingabe = (ueber: Partial<EricPruefungInput> = {}): EricPruefungInput => ({
  ericHome: "/gibt/es/nicht",
  herstellerId: "12345",
  arch: "x64",
  jahr: JAHR,
  produktVersion: "1.0.0",
  ...ueber,
});

describe("pruefeEric vor dem Start von ERiC", () => {
  it("ohne ERiC: nennt das und startet nichts", async () => {
    const ergebnis = await pruefeEric(eingabe({ ericHome: null }));
    expect(ergebnis.ok).toBe(false);
    expect(ergebnis.fehler).toEqual(["Kein ERiC gefunden: ERIC_HOME setzen oder ERiC in Haben unter Einstellungen › ELSTER › ERiC herunterladen."]);
    expect(ergebnis.proben).toEqual([]);
  });

  it("ohne Hersteller-ID: nennt genau das", async () => {
    const home = mkdtempSync(join(tmpdir(), "haben-eric-pruefen-test-"));
    kopien.push(home);
    mkdirSync(join(home, "lib/plugins"), { recursive: true });
    writeFileSync(join(home, "lib/libericapi.so"), "");
    writeFileSync(join(home, "lib/plugins", `libcheckUStVA_${JAHR}.so`), "");
    const ergebnis = await pruefeEric(eingabe({ ericHome: home, herstellerId: undefined }));
    expect(ergebnis.fehler).toEqual(["Es fehlt die eigene Hersteller-ID (ELSTER_HERSTELLER_ID)."]);
    expect(ergebnis.herstellerIdAngenommen).toBeNull();
    expect(ergebnis.proben).toEqual([]);
  });

  it("eine Hersteller-ID ohne fünf Ziffern gilt als ungültig", async () => {
    const ergebnis = await pruefeEric(eingabe({ herstellerId: "12a45" }));
    expect(ergebnis.fehler).toContain("ELSTER_HERSTELLER_ID ist ungültig: fünf Ziffern erwartet.");
  });

  it("ohne Bibliothek: nennt ihren Pfad", async () => {
    const ergebnis = await pruefeEric(eingabe({ ericHome: "/gibt/es/nicht" }));
    expect(ergebnis.fehler).toContain("Bibliothek fehlt: /gibt/es/nicht/lib/libericapi.so");
  });

  it("ohne Prüf-Plugin der UStVA: nennt die Datei", async () => {
    const ergebnis = await pruefeEric(eingabe({ ericHome: "/gibt/es/nicht" }));
    expect(ergebnis.fehler).toContain(`Plugin fehlt: /gibt/es/nicht/lib/plugins2/libcheckUStVA_${JAHR}.so`);
  });

  it("auf arm64 ohne ERIC_WORKER_COMMAND: nennt das, mit Befehl nicht", async () => {
    const ohne = await pruefeEric(eingabe({ arch: "arm64" }));
    expect(ohne.fehler).toContain("ERiC gibt es nur für Linux x86_64: auf arm64 ERIC_WORKER_COMMAND setzen (ELSTER auf arm64).");
    const mit = await pruefeEric(eingabe({ arch: "arm64", workerCommand: ["qemu-x86_64", "bun"] }));
    expect(mit.fehler.join()).not.toContain("ERIC_WORKER_COMMAND");
  });
});

describe.skipIf(!mockHome)("pruefeEric mit dem ERiC-Nachbau", () => {
  it("prüft die erfundene UStVA und die Format-Proben, nur mit Validieren", async () => {
    const home = ericHome(true);
    // Versionsdatei, die Haben beim Herunterladen schreibt (install.ts)
    writeFileSync(join(home, "HABEN_ERIC_VERSION"), "45.1.3.0\n");
    const ergebnis = await pruefeEric(eingabe({ ericHome: home }));
    expect(ergebnis).toMatchObject({ ok: true, fehler: [], ericHome: home, version: "45.1.3.0", herstellerIdAngenommen: true });
    expect(ergebnis.proben.map((p) => [p.name, p.datenartVersion, p.ok, p.code])).toEqual([
      ["UStVA (erfundene Testmeldung)", `UStVA_${JAHR}`, true, 0],
      ["Postfach abfragen", "PostfachAnfrage_32", true, 0],
      ["Postfach-Abholung bestätigen", "PostfachBestaetigung_32", true, 0],
    ]);
  });

  it("abgelehnte Hersteller-ID: angenommen nein, mit Code und Meldung von ERiC", async () => {
    const ergebnis = await pruefeEric(eingabe({ ericHome: ericHome(true), herstellerId: "00000" }));
    expect(ergebnis.ok).toBe(false);
    expect(ergebnis.herstellerIdAngenommen).toBe(false);
    expect(ergebnis.proben[0]).toMatchObject({ ok: false, code: 99, meldungen: ["Die HerstellerID ist nicht zugelassen."] });
    expect(ericPruefungAlsText(ergebnis)).toContain("Hersteller-ID angenommen: nein");
  });

  it("gibt keine Daten einer Firma aus: weder Steuernummer noch Namen", async () => {
    const ergebnis = await pruefeEric(eingabe({ ericHome: ericHome(true) }));
    for (const text of [JSON.stringify(ergebnis), ericPruefungAlsText(ergebnis)]) {
      expect(text).not.toMatch(/\d{10,}/);
      expect(text).not.toMatch(/Mustermann|Steuernummer/);
    }
  });

  it("Text: Version, Pfad, Hersteller-ID und jede Probe mit Code", async () => {
    const home = ericHome(true);
    const text = ericPruefungAlsText(await pruefeEric(eingabe({ ericHome: home })));
    expect(text).toContain("ERiC: von Hand eingebunden (keine Versionsdatei)");
    expect(text).toContain(`Pfad: ${home}`);
    expect(text).toContain("Hersteller-ID angenommen: ja");
    expect(text).toContain(`✓ UStVA (erfundene Testmeldung) (UStVA_${JAHR}): 0`);
  });
});

describe("ericPruefungAlsText", () => {
  it("nennt jeden Fehler vor dem Start", () => {
    const text = ericPruefungAlsText({ ok: false, fehler: ["A fehlt.", "B fehlt."], ericHome: null, version: null, herstellerIdAngenommen: null, proben: [] });
    expect(text).toContain("✗ A fehlt.\n✗ B fehlt.");
    expect(text).toContain("Hersteller-ID angenommen: nicht geprüft");
  });
});
