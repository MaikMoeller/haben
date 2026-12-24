import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { umgebung } from "./test-docker.ts";

let t: ReturnType<typeof umgebung>;
beforeEach(() => {
  t = umgebung();
});
afterEach(() => t.aufraeumen());

describe("--json", () => {
  it("liefert nach dem Start genau ein Objekt, den Einrichtungscode nur dort und keine Docker-Ausgabe auf stdout", async () => {
    const ausfuehren = t.docker.ausfuehren;
    const direkt: string[][] = [];
    t.docker.ausfuehren = (befehl, optionen) => {
      if (optionen.sichtbar) direkt.push(befehl);
      return ausfuehren(befehl, optionen);
    };
    const r = await t.lauf("neu", "nord", "nord.example.de", "--json");
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      schema: 1,
      name: "nord",
      domain: "nord.example.de",
      verzeichnis: join(t.basis, "nord"),
      version: "10.0.0",
      gestartet: true,
      einrichtungscode: "abcd-efgh",
    });
    expect(r.stderr).toContain("Angelegt:");
    expect(r.stderr).not.toContain("abcd-efgh");
    expect(direkt).toEqual([]);
  });

  it("gibt bei --json die Meldung von Docker auf stderr weiter, wenn ein sichtbarer Aufruf scheitert", async () => {
    const ausfuehren = t.docker.ausfuehren;
    t.docker.ausfuehren = async (befehl, optionen) =>
      befehl.includes("pull") ? { code: 1, stdout: "", stderr: "toomanyrequests: pull rate limit" } : ausfuehren(befehl, optionen);
    const r = await t.lauf("neu", "nord", "nord.example.de", "--json");
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("toomanyrequests");
  });

  it("zeigt in liste nur die drei öffentlichen Werte, auch mit Betreiber und SSO", async () => {
    expect(JSON.parse((await t.lauf("liste", "--json")).stdout)).toEqual({ schema: 1, instanzen: [] });
    t.eingabe("sehr-geheim");
    const r = await t.lauf(
      "neu",
      "nord",
      "nord.example.de",
      "--json",
      "--nicht-starten",
      "--betreiber-name",
      "Büro",
      "--sso",
      "--oidc-issuer",
      "https://sso.example.de",
      "--oidc-client-id",
      "nord",
      "--oidc-client-secret-stdin",
    );
    expect(JSON.parse(r.stdout)).toMatchObject({ schema: 1, gestartet: false, einrichtungscode: null });
    expect(r.stdout + r.stderr).not.toContain("sehr-geheim");
    expect(JSON.parse((await t.lauf("liste", "--json")).stdout)).toEqual({
      schema: 1,
      instanzen: [{ name: "nord", domain: "nord.example.de", verzeichnis: join(t.basis, "nord") }],
    });
  });

  it("meldet den Status der App als Daten und zeigt gestoppte Instanzen ohne erfundene Werte", async () => {
    for (const n of ["a", "b"]) await t.lauf("neu", n, `${n}.example.de`, "--nicht-starten");
    t.docker.z.gestoppt.add("b");
    const r = await t.lauf("status", "--json");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      schema: 1,
      instanzen: [
        { name: "a", eingetragen: "10.0.0", erreichbar: true, httpStatus: 200, zustand: "laeuft", app: { version: "9.9.9", summary: { eric: "44.3.6.0" } } },
        { name: "b", zustand: "gestoppt", app: null },
      ],
    });
  });

  it.each(["composeKaputt", "zuAlt", "configKaputt"] as const)("kennzeichnet fehlgeschlagene Abfragen (%s) mit einem Fehlercode", async (fall) => {
    await t.lauf("neu", "a", "a.example.de", "--nicht-starten");
    t.docker.z[fall].add("a");
    const r = await t.lauf("status", "--json");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("a");
    expect(JSON.parse(r.stdout)).toMatchObject({ schema: 1, instanzen: [{ name: "a" }] });
    expect((await t.lauf("status")).status).toBe(0);
  });

  it("meldet bei neu --json einen Fehler, wenn Docker die Logs mit dem Einrichtungscode nicht liefern kann (#945)", async () => {
    const docker = t.docker.ausfuehren;
    t.docker.ausfuehren = async (befehl, optionen) => {
      if (befehl.join(" ") === "docker compose logs app") return { code: 1, stdout: "", stderr: "Fehler beim Lesen der Logs" };
      return docker(befehl, optionen);
    };
    const r = await t.lauf("neu", "a", "a.example.de", "--json");
    expect(r.status, r.stdout).toBe(1);
    expect(JSON.parse(r.stdout)).toMatchObject({ schema: 1, gestartet: true, einrichtungscode: null });
    expect(r.stderr).toContain("docker compose logs app");
  });

  it("bricht einen misslungenen Start mit Fehlercode ab", async () => {
    t.docker.z.upKaputt.add("a");
    const r = await t.lauf("neu", "a", "a.example.de", "--json");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("nicht starten");
    expect(r.stdout).not.toContain("gestartet");
  });
});

describe("update mit Auswahl", () => {
  beforeEach(async () => {
    for (const n of ["a", "b", "c"]) await t.lauf("neu", n, `${n}.example.de`, "--version", "9.9.9", "--nicht-starten");
    t.docker.aufrufe.length = 0;
  });
  const datei = (name: string) => readFileSync(join(t.basis, name, "compose.override.yml"), "utf8");

  it("aktualisiert nur a, auch wenn b das Ziel schon überschritten hat", async () => {
    const vorher = datei("b");
    t.docker.z.versionen.set("b", "11.1.1");
    const r = await t.lauf("update", "a", "--version", "10.1.0");
    expect(r.status, r.stderr).toBe(0);
    expect(datei("a")).toContain("tristanteu/haben:10.1.0");
    expect(datei("b")).toBe(vorher);
    expect(t.docker.z.gestartet.get("a")).toBe("tristanteu/haben:10.1.0");
    expect(t.docker.aufrufe.every((aufruf) => aufruf.startsWith("a "))).toBe(true);
    expect(t.docker.z.beimBackup.get("a")).toBe("tristanteu/haben:9.9.9");
  });
  it("fasst jede ausgewählte Instanz nur einmal an", async () => {
    expect((await t.lauf("update", "a", "c", "a", "--neueste")).status).toBe(0);
    expect(t.docker.aufrufe.filter((a) => a.endsWith("up -d"))).toEqual(["a compose up -d", "c compose up -d"]);
  });
  it.each([
    ["a", "unbekannt"],
    ["a", "--caddy"],
    ["a", "--json"],
    ["a", "--ja"],
  ])("prüft die ganze Auswahl vorab (%s %s)", async (...args) => {
    expect((await t.lauf("update", ...args)).status).toBe(1);
    expect(t.docker.aufrufe).toEqual([]);
  });
});
