/**
 * backup-zeit <name> HH:MM mit nachgebautem docker (#2603): ändert nur BACKUP_TIME in der .env einer Instanz und
 * startet nur den Dienst backup neu; die App, die Datenbank und der gemeinsame Caddy bleiben, wie sie sind.
 */
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { envWerte } from "./env-datei.ts";
import { HILFE } from "./haben-instanzen.ts";
import { umgebung } from "./test-docker.ts";

let t: ReturnType<typeof umgebung>;
beforeEach(() => {
  t = umgebung();
});
afterEach(() => t.aufraeumen());

const roh = (name: string) => readFileSync(join(t.basis, name, ".env"), "utf8");
const env = (name: string) => envWerte(roh(name));

async function anlegen(...namen: string[]) {
  for (const n of namen) expect((await t.lauf("neu", n, `${n}.example.de`, "--nicht-starten")).status).toBe(0);
  t.docker.aufrufe.length = 0;
}

/** Aufrufe, die etwas verändern: alles außer dem Lesen des Zustands */
const veraendernd = () => t.docker.aufrufe.filter((a) => !a.endsWith(" compose ps -a --format json"));

describe("backup-zeit", () => {
  it("ändert nur die Zeile BACKUP_TIME, alle übrigen Zeilen bleiben Byte für Byte, die Rechte 600", async () => {
    await anlegen("firma1", "firma2");
    const vorher = roh("firma1").split("\n");
    const r = await t.lauf("backup-zeit", "firma1", "02:40");
    expect(r.status, r.stderr).toBe(0);
    const nachher = roh("firma1").split("\n");
    expect(nachher).toHaveLength(vorher.length);
    expect(nachher.filter((z, i) => z !== vorher[i])).toEqual(["BACKUP_TIME=02:40"]);
    expect(vorher.filter((z, i) => z !== nachher[i])).toEqual(["BACKUP_TIME="]);
    expect(statSync(join(t.basis, "firma1", ".env")).mode & 0o777).toBe(0o600);
    expect(r.stdout).toContain("02:40");
  });

  it("lässt jede andere Instanz unberührt: .env und docker", async () => {
    await anlegen("firma1", "firma2");
    const zwei = roh("firma2");
    await t.lauf("backup-zeit", "firma1", "02:40");
    expect(roh("firma2")).toBe(zwei);
    expect(t.docker.aufrufe.some((a) => a.startsWith("firma2 "))).toBe(false);
  });

  it("startet nur den Dienst backup neu: ohne Abhängigkeiten, kein Aufruf berührt app, db oder den Caddy", async () => {
    await anlegen("firma1");
    const r = await t.lauf("backup-zeit", "firma1", "02:40");
    expect(r.status, r.stderr).toBe(0);
    // --no-deps: depends_on der Vorlage ließe Compose sonst db (und über sie die App) prüfen und neu erstellen
    expect(veraendernd()).toEqual(["firma1 compose up -d --no-deps backup"]);
    expect(t.docker.aufrufe.some((a) => a.startsWith("proxy "))).toBe(false);
    for (const a of t.docker.aufrufe) expect(a, a).not.toMatch(/\b(app|db|caddy|restart|down|stop|rm|pull)\b/);
  });

  it("schreibt die .env, bevor backup neu startet", async () => {
    await anlegen("firma1");
    let beimStart: string | undefined;
    const echt = t.docker.ausfuehren;
    t.docker.ausfuehren = async (befehl, o) => {
      if (befehl.join(" ").endsWith("up -d --no-deps backup")) beimStart = roh("firma1");
      return echt(befehl, o);
    };
    // lauf() liest docker.ausfuehren bei jedem Aufruf neu
    await t.lauf("backup-zeit", "firma1", "02:40");
    expect(beimStart).toContain("\nBACKUP_TIME=02:40\n");
  });

  it("ersetzt auch eine schon gesetzte Zeit und hängt nichts doppelt an", async () => {
    await anlegen("firma1");
    await t.lauf("backup-zeit", "firma1", "02:40");
    await t.lauf("backup-zeit", "firma1", "23:59");
    expect(env("firma1").get("BACKUP_TIME")).toBe("23:59");
    expect(roh("firma1").match(/^BACKUP_TIME=/gm)).toHaveLength(1);
  });

  it("hängt die Zeile an, wenn die .env sie nicht kennt (von Hand angelegt)", async () => {
    await anlegen("firma1");
    writeFileSync(join(t.basis, "firma1", ".env"), "COMPOSE_PROJECT_NAME=haben-firma1\nDOMAIN=firma1.example.de");
    expect((await t.lauf("backup-zeit", "firma1", "00:00")).status).toBe(0);
    expect(roh("firma1")).toBe("COMPOSE_PROJECT_NAME=haben-firma1\nDOMAIN=firma1.example.de\nBACKUP_TIME=00:00\n");
  });

  it("schreibt bei gestoppter Instanz nur die .env, startet nichts und sagt, wann die Zeit gilt", async () => {
    await anlegen("firma1");
    t.docker.z.gestoppt.add("firma1");
    const r = await t.lauf("backup-zeit", "firma1", "02:40");
    expect(r.status, r.stderr).toBe(0);
    expect(env("firma1").get("BACKUP_TIME")).toBe("02:40");
    expect(veraendernd()).toEqual([]);
    expect(r.stdout).toContain("nächsten Start");
  });

  it("bricht bei einem Fehler von Compose ab, ohne etwas zu ändern", async () => {
    await anlegen("firma1");
    t.docker.z.composeKaputt.add("firma1");
    const vorher = roh("firma1");
    const r = await t.lauf("backup-zeit", "firma1", "02:40");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("nichts geändert");
    expect(roh("firma1")).toBe(vorher);
    expect(veraendernd()).toEqual([]);
  });

  it("meldet, wenn der Neustart von backup scheitert; die .env hat dann die neue Zeit", async () => {
    await anlegen("firma1");
    t.docker.z.upKaputt.add("firma1");
    const r = await t.lauf("backup-zeit", "firma1", "02:40");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("backup");
    expect(r.stderr).toContain("docker compose up -d --no-deps backup");
    expect(env("firma1").get("BACKUP_TIME")).toBe("02:40");
  });

  it("lehnt eine unbekannte Instanz ab, ohne etwas zu ändern", async () => {
    await anlegen("firma1");
    const vorher = roh("firma1");
    const r = await t.lauf("backup-zeit", "firma9", "02:40");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("firma9");
    expect(r.stderr).toContain("nichts geändert");
    expect(roh("firma1")).toBe(vorher);
    expect(t.docker.aufrufe).toEqual([]);
  });

  it.each(["24:00", "3:15", "02:60", "02:40:00", "", "2:4", "morgens"])("lehnt die Uhrzeit %j ab, ohne etwas zu ändern", async (zeit) => {
    await anlegen("firma1");
    const vorher = roh("firma1");
    const r = await t.lauf("backup-zeit", "firma1", zeit);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("HH:MM");
    expect(roh("firma1")).toBe(vorher);
    expect(t.docker.aufrufe).toEqual([]);
  });

  it.each([[[]], [["firma1"]], [["firma1", "02:40", "03:00"]]])("lehnt die Angaben %j ab, ohne etwas zu ändern", async (angaben) => {
    await anlegen("firma1");
    const vorher = roh("firma1");
    const r = await t.lauf("backup-zeit", ...angaben);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Aufruf: bun deploy/instanzen/haben-instanzen.ts backup-zeit <name> HH:MM");
    expect(roh("firma1")).toBe(vorher);
    expect(t.docker.aufrufe).toEqual([]);
  });

  it("nimmt --backup-zeit nur bei neu: bei anderen Befehlen heißt es „gilt nur für neu“", async () => {
    await anlegen("firma1");
    for (const befehl of [["backup-zeit", "firma1", "02:40"], ["liste"], ["status"], ["update"], ["firmen"]]) {
      const r = await t.lauf(...befehl, "--backup-zeit", "03:00");
      expect(r.status, befehl.join(" ")).toBe(1);
      expect(r.stderr, befehl.join(" ")).toContain("--backup-zeit gilt nur für neu.");
    }
    expect(env("firma1").get("BACKUP_TIME")).toBe("");
    expect(t.docker.aufrufe).toEqual([]);
  });

  it("weicht die Prüfung der anderen Befehle nicht auf: zusätzliche Angaben bleiben ein Fehler", async () => {
    expect((await t.lauf("update", "firma1")).stderr).toContain("Keine Instanz unter der Basis: firma1");
    for (const befehl of ["liste", "status"]) {
      const r = await t.lauf(befehl, "firma1");
      expect(r.status, befehl).toBe(1);
      expect(r.stderr, befehl).toContain(`${befehl} nimmt keine weiteren Angaben: firma1`);
    }
  });

  it("steht in der Hilfe und in der Meldung zum unbekannten Befehl", async () => {
    expect(HILFE).toContain("backup-zeit <name> HH:MM");
    expect(HILFE).toContain("--backup-zeit HH:MM");
    const r = await t.lauf("gibtsnicht");
    expect(r.stderr).toContain("backup-zeit");
  });
});
