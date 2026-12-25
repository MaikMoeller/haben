import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { laufArgumente } from "./loeschen.ts";
import { umgebung } from "./test-podman.ts";
import { rohSetzen, rohWerte } from "./umgebungsdatei.ts";

let t: ReturnType<typeof umgebung>;
beforeEach(() => {
  t = umgebung();
});
afterEach(() => t.aufraeumen());

const neu = (name = "firma1", ...mehr: string[]) => t.lauf("neu", name, `${name}.example.de`, "--quadlets", "--version", "9.0.0", ...mehr);
const stelle = (anfang: string) => t.aufrufe.findIndex((a) => a.startsWith(anfang));

describe("neu --quadlets", () => {
  it("legt Units, Einstellungen und Secrets an und startet Datenbank, Rolle, App und Timer der Reihe nach", async () => {
    const r = await neu();
    expect(r).toMatchObject({ status: 0, stderr: "" });
    expect(r.stdout).toContain("Einrichtungscode: abcd-efgh");
    const reihe = [
      "systemctl --user daemon-reload",
      "systemctl --user start haben-firma1-db",
      "podman exec -i haben-firma1-db createuser",
      "systemctl --user start haben-firma1-app",
    ];
    expect(reihe.map(stelle)).toEqual(reihe.map(stelle).toSorted((a, b) => a - b));
    expect(reihe.map(stelle)).not.toContain(-1);
    expect(t.aufrufe).toContain("systemctl --user enable --now haben-firma1-backup.timer");
    expect(existsSync(join(t.dir, ".config/systemd/user/haben-firma1-backup.timer"))).toBe(true);
    expect(rohWerte(t.env("firma1")).get("BETTER_AUTH_URL")).toBe("https://firma1.example.de");
    expect(statSync(join(t.basis, "firma1", "haben.env")).mode & 0o777).toBe(0o600);
  });

  it("hält Geheimnisse aus Dateien und Argumenten heraus", async () => {
    await neu("firma1", "--sso", "--oidc-issuer", "https://auth.example.de", "--oidc-client-id", "haben", "--oidc-client-secret-stdin");
    expect(t.z.secrets.get("haben-firma1-oidc-client-secret")).toBe("clientsecret-geheim");
    expect(t.z.secrets.size).toBe(7);
    const passwort = /haben_app:(\w+)@haben-firma1-db/.exec(t.z.secrets.get("haben-firma1-database-url") ?? "")?.[1];
    expect(t.eingaben.get("haben-firma1-db")).toBe(`${passwort}\n${passwort}\n`);
    const instanz = join(t.basis, "firma1");
    const text = [...t.dateien().map((d) => join(t.units, d)), ...readdirSync(instanz).map((d) => join(instanz, d))]
      .map((d) => readFileSync(d, "utf8"))
      .join("\n");
    for (const wert of [...t.z.secrets.values(), passwort ?? "?"]) {
      expect(text).not.toContain(wert);
      expect(t.aufrufe.join("\n")).not.toContain(wert);
    }
    expect(t.unit("haben-firma1-app")).toMatch(/^Secret=haben-firma1-oidc-client-secret,/m);
  });

  it("übernimmt die Härtung der Vorlage und lässt keinen Namen der einzelnen Installation stehen", async () => {
    await neu();
    const app = t.unit("haben-firma1-app");
    for (const zeile of ["ReadOnly=true", "DropCapability=ALL", "NoNewPrivileges=true", "Image=docker.io/tristanteu/haben:9.0.0"])
      expect(app.split("\n")).toContain(zeile);
    expect(app).toMatch(/^Secret=haben-firma1-migration-database-url,/m);
    expect(app).toContain("target=haben-smtp");
    for (const datei of t.dateien().filter((d) => d.includes("firma1"))) {
      const text = readFileSync(join(t.units, datei), "utf8");
      const aktiv = text.split("\n").filter((z) => !z.startsWith("#"));
      expect(aktiv.join("\n")).not.toMatch(/AutoUpdate|:latest|%h/);
      expect(aktiv.filter((z) => /[=\s]haben-(?!firma1|proxy-firma1)/.test(z))).toEqual([]);
      if (datei.endsWith(".network")) expect(text).toContain("Options=isolate=strict");
    }
  });

  it("blendet die FinTS-Nummer des Images aus, solange keine eigene angegeben ist", async () => {
    await neu();
    await neu("firma2", "--fints-produkt-id", "ABC123");
    expect(t.unit("haben-firma1-app")).toContain(`Volume=${t.basis}/firma1/ohne-fints:/app/fints-produkt-id:ro,Z`);
    expect(t.unit("haben-firma2-app")).not.toContain("ohne-fints");
  });

  it("hängt den laufenden Caddy ohne Neustart in das Netz der zweiten Instanz", async () => {
    await neu();
    t.aufrufe.length = 0;
    expect((await t.lauf("neu", "firma2", "firma2.example.de", "--version", "9.0.0")).status).toBe(0);
    expect(t.aufrufe).toContain("podman network connect haben-proxy-firma2 haben-proxy-caddy");
    expect(t.aufrufe.filter((a) => /restart haben-proxy-caddy/.test(a))).toEqual([]);
    expect(t.unit("haben-proxy-caddy")).toMatch(/^Network=haben-proxy-firma1\.network\nNetwork=haben-proxy-firma2\.network$/m);
  });

  it("räumt alles Eigene weg, wenn ein Secret scheitert", async () => {
    t.z.kaputt.add("podman secret create --env=true haben-firma1-encryption-key");
    expect((await neu()).status).toBe(1);
    expect([t.dateien(), readdirSync(t.basis), [...t.z.secrets]]).toEqual([[], [], []]);
  });

  it("nennt nach einem gescheiterten Start die Schritte von Hand und behält die Schlüssel", async () => {
    t.z.kaputt.add("systemctl --user start haben-firma1-db");
    const r = await neu();
    expect(r.stderr).toContain("systemctl --user start haben-firma1-app");
    expect(t.z.secrets.has("haben-firma1-encryption-key")).toBe(true);
  });

  it.each(["app", "x-db", "proxy-x"])("lehnt den Namen %s ab", async (name) => {
    expect((await neu(name)).status).toBe(1);
    expect(t.dateien()).toEqual([]);
  });

  it("überschreibt nichts Vorhandenes und verlangt Podman 5", async () => {
    t.z.volumes.add("haben-firma1-belege");
    expect((await neu()).stderr).toContain("haben-firma1-belege");
    t.z.volumes.clear();
    t.schreiben(join(t.units, "haben-firma1-db.container"), "von Hand");
    expect((await neu()).stderr).toContain("haben-firma1-db.container gibt es schon");
    expect(t.unit("haben-firma1-db")).toBe("von Hand");
    rmSync(join(t.units, "haben-firma1-db.container"));
    t.z.podman = "4.9.3";
    expect((await neu("firma2")).stderr).toContain("Podman 5.0");
    expect(t.dateien()).toEqual([]);
  });

  it("vergibt eine Domain nur einmal", async () => {
    await neu("firma1", "--eigener-proxy");
    const r = await t.lauf("neu", "firma2", "firma1.example.de", "--version", "9.0.0", "--eigener-proxy");
    expect(r.stderr).toContain("gehört schon zur Instanz firma1");
    expect(existsSync(join(t.basis, "firma2"))).toBe(false);
  });

  it("bindet mit --nicht-starten die zweite Instanz über einen Neustart des Caddy an", async () => {
    await neu();
    t.aufrufe.length = 0;
    const r = await neu("firma2", "--nicht-starten");
    expect(r.stdout).toMatch(/systemctl --user restart haben-proxy-caddy .*\n *systemctl --user start haben-firma2-db\n/);
    expect(t.aufrufe.filter((a) => /systemctl --user (start|restart|enable)/.test(a))).toEqual([]);
  });

  it("legt mit --eigener-proxy nur das Netz an und nennt den Block", async () => {
    const r = await neu("firma1", "--eigener-proxy", "--backup-zeit", "02:10", "--eric-home", "/opt/eric");
    expect(r).toMatchObject({ status: 0 });
    expect(r.stdout).toContain("reverse_proxy haben-firma1:3000");
    expect(t.dateien()).toContain("haben-proxy-firma1.network");
    expect(t.dateien()).not.toContain("haben-proxy-caddy.container");
    expect(t.unit("haben-firma1-app")).toContain("Volume=/opt/eric:/opt/eric:ro");
    expect(readFileSync(join(t.dir, ".config/systemd/user/haben-firma1-backup.timer"), "utf8")).toContain("02:10:00");
  });

  it("liefert mit --json den Code und bei unlesbarem Protokoll null und Exit-Code 1", async () => {
    expect(JSON.parse((await neu("firma1", "--json")).stdout)).toMatchObject({ schema: 1, gestartet: true, einrichtungscode: "abcd-efgh" });
    t.z.kaputt.add("podman logs");
    const r = await neu("firma2", "--json");
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout)).toMatchObject({ gestartet: true, einrichtungscode: null });
  });

  it("nennt in haben.env die Secrets dieser Instanz, die Pfade im Container bleiben", async () => {
    await neu();
    expect(t.env("firma1")).not.toMatch(/[\s`]haben-(smtp|imap|app)/);
  });

  it("hält Compose-Instanzen neben einem eigenen Caddy in proxy/ nicht für Quadlets", async () => {
    t.schreiben(join(t.basis, "proxy", "Caddyfile"), "");
    t.schreiben(join(t.basis, "alt", "compose.yml"), "");
    t.schreiben(join(t.basis, "alt", ".env"), "COMPOSE_PROJECT_NAME=haben-alt\nDOMAIN=alt.example.de\n");
    expect((await t.lauf("liste")).stdout).toContain("alt.example.de");
  });

  it("mischt Compose und Quadlets nicht unter einer Basis", async () => {
    t.schreiben(join(t.basis, "alt", "compose.yml"), "");
    t.schreiben(join(t.basis, "alt", ".env"), "COMPOSE_PROJECT_NAME=haben-alt\n");
    expect((await neu()).stderr).toContain("Docker Compose");
    expect(t.dateien()).toEqual([]);
  });
});

describe("Der gemeinsame Caddy", () => {
  const andereBasis = (...args: string[]) => t.lauf(...args, "--basis", join(t.dir, "zweite"));

  it("bleibt bei seiner Basis, eine zweite Basis braucht --eigener-proxy", async () => {
    await neu();
    const vorher = t.unit("haben-proxy-caddy");
    t.aufrufe.length = 0;
    const zweite = ["neu", "firma2", "firma2.example.de", "--quadlets", "--version", "9.0.0"];
    const r = await andereBasis(...zweite);
    expect(t.unit("haben-proxy-caddy")).toBe(vorher);
    expect(t.aufrufe).not.toContain("systemctl --user restart haben-proxy-caddy");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--eigener-proxy");
    expect(t.dateien().filter((d) => d.includes("firma2"))).toEqual([]);
    expect((await andereBasis(...zweite, "--nicht-starten", "--eigener-proxy")).status).toBe(0);
    expect((await andereBasis("update", "--caddy")).stderr).toContain("Keinen gemeinsamen Caddy");
    expect(t.unit("haben-proxy-caddy")).toBe(vorher);
  });

  it("behält von Hand geänderte Zeilen seiner Unit, wenn eine Instanz dazukommt", async () => {
    await neu();
    const pfad = join(t.units, "haben-proxy-caddy.container");
    t.schreiben(pfad, t.unit("haben-proxy-caddy").replace("PublishPort=80:80", "PublishPort=8080:80\nNetwork=eigenes.network"));
    await neu("firma2");
    const unit = t.unit("haben-proxy-caddy").split("\n");
    expect(unit).toContain("PublishPort=8080:80");
    expect(unit).not.toContain("PublishPort=80:80");
    expect(unit.filter((z) => z.startsWith("Network=")).sort()).toEqual([
      "Network=eigenes.network",
      "Network=haben-proxy-firma1.network",
      "Network=haben-proxy-firma2.network",
    ]);
  });

  it("hält die Basis nach dem Löschen der letzten Instanz bei Quadlets, auch zum Nachholen mit entfernen", async () => {
    await neu();
    await t.lauf("sperren", "firma1");
    await t.lauf("export", "firma1", join(t.dir, "export"));
    t.z.kaputt.add("podman exec haben-proxy-caddy caddy reload");
    expect((await t.lauf("loeschen", "firma1", "--ja")).stderr).toContain("entfernen firma1");
    t.z.kaputt.clear();
    expect(await t.lauf("entfernen", "firma1")).toMatchObject({ status: 0, stderr: "" });
    expect(t.z.netze.has("haben-proxy-firma1")).toBe(false);
    expect((await t.lauf("neu", "firma2", "firma2.example.de", "--version", "9.0.0")).status).toBe(0);
    expect(t.dateien()).toContain("haben-firma2-app.container");
  });

  it("macht aus einem eigenen Caddyfile in proxy/ vor der ersten Instanz keine Basis mit Quadlets", async () => {
    t.schreiben(join(t.basis, "proxy", "Caddyfile"), "");
    await t.lauf("neu", "firma1", "firma1.example.de", "--version", "9.0.0", "--eigener-proxy");
    expect(t.aufrufe.filter((a) => /^(podman|systemctl)/.test(a))).toEqual([]);
    expect(t.dateien()).toEqual([]);
  });
});

describe("Betrieb", () => {
  beforeEach(async () => {
    await neu();
    await neu("firma2");
    t.aufrufe.length = 0;
  });

  it("sichert vor dem Update mit der alten Version und startet dann die neue", async () => {
    expect((await t.lauf("update", "firma1", "--version", "9.1.0")).status).toBe(0);
    expect(t.beimBackup).toEqual(["docker.io/tristanteu/haben:9.0.0"]);
    for (const d of ["app", "db", "backup"]) expect(t.unit(`haben-firma1-${d}`)).toMatch(/^Image=\S+:9\.1\.0$/m);
    expect(t.unit("haben-firma2-app")).toContain(":9.0.0");
    expect(t.z.versionen.get("firma1")).toBe("9.1.0");
  });

  it("aktualisiert nicht ohne Backup, nicht ohne Image und nicht auf eine ältere Version", async () => {
    const vorher = t.unit("haben-firma1-app");
    t.z.kaputt.add("systemctl --user start haben-firma1-backup");
    expect((await t.lauf("update", "--version", "9.1.0")).stderr).toContain("Sicherung vor dem Update fehlgeschlagen");
    t.z.kaputt = new Set(["podman image exists", "podman pull"]);
    expect((await t.lauf("update", "--version", "9.1.0")).status).toBe(1);
    // Zurückgeschriebene Units wieder einlesen, sonst gelten sie für systemd als geändert
    expect(t.aufrufe.at(-1)).toBe("systemctl --user daemon-reload");
    t.z.kaputt.clear();
    expect((await t.lauf("update", "--version", "8.0.0")).stderr).toContain("älter");
    expect(t.unit("haben-firma1-app")).toBe(vorher);
    expect(t.aufrufe.filter((a) => /restart/.test(a))).toEqual([]);
  });

  it("hält einen gestoppten Dienst mit Fehlercode für gestoppt, einen abgestürzten nicht", async () => {
    t.z.zustand.set("haben-firma1-app", "ActiveState=failed\nSubState=failed\nNRestarts=0");
    t.z.zustand.set("haben-firma2-app", "ActiveState=failed\nSubState=failed\nNRestarts=4");
    const { instanzen } = JSON.parse((await t.lauf("status", "--json")).stdout);
    expect(instanzen.map((i: { zustand: string }) => i.zustand)).toEqual(["gestoppt", "neustart"]);
  });

  it("schreibt die Liste für Firma wechseln ohne Anführungszeichen und startet die Apps neu", async () => {
    expect((await t.lauf("firmen")).status).toBe(0);
    for (const f of ["firma1", "firma2"]) {
      expect(rohWerte(t.env(f)).get("HABEN_FIRMEN")).toBe("firma1|https://firma1.example.de;firma2|https://firma2.example.de");
      expect(t.aufrufe).toContain(`systemctl --user restart haben-${f}-app`);
    }
  });

  it("überschreibt keine Liste mit Gruppen (#3918) und startet keine App neu", async () => {
    const datei = join(t.basis, "firma2", "haben.env");
    const vorher = `${readFileSync(datei, "utf8")}HABEN_FIRMEN=Studio Nord|https://nord.example.de|haben-nord-inhaber\n`;
    writeFileSync(datei, vorher);
    const r = await t.lauf("firmen");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("firma2 nennt in HABEN_FIRMEN Gruppen für SSO");
    expect(readFileSync(datei, "utf8")).toBe(vorher);
    expect(rohWerte(t.env("firma1")).get("HABEN_FIRMEN")).toBeUndefined();
    expect(t.aufrufe.filter((a) => a.includes("restart"))).toEqual([]);
  });

  it("ändert die Uhrzeit des Backups nur im Timer", async () => {
    expect((await t.lauf("backup-zeit", "firma1", "02:40")).status).toBe(0);
    expect(readFileSync(join(t.dir, ".config/systemd/user/haben-firma1-backup.timer"), "utf8")).toContain("OnCalendar=*-*-* 02:40:00");
    expect(t.aufrufe).toEqual(["systemctl --user daemon-reload", "systemctl --user try-restart haben-firma1-backup.timer"]);
  });

  it("sperrt und entsperrt über haben.env", async () => {
    t.z.versionen.set("firma1", "8.9.9");
    expect((await t.lauf("sperren", "firma1")).stderr).toContain("stimmen nicht überein");
    expect(rohWerte(t.env("firma1")).get("HABEN_READONLY")).toBeUndefined();
    t.z.versionen.set("firma1", "9.0.0");
    expect((await t.lauf("sperren", "firma1")).stdout).toContain("nur lesbar");
    expect(rohWerte(t.env("firma1")).get("HABEN_READONLY")).toBe("true");
    expect((await t.lauf("entsperren", "firma1")).stdout).toContain("wieder beschreibbar");
  });

  it("löscht nicht ohne geprüften Export und nimmt keinen Export mit nicht eingelesenen Units", async () => {
    await t.lauf("sperren", "firma1");
    expect((await t.lauf("loeschen", "firma1", "--ja")).stderr).toContain("Kein gültiger Vollexport");
    t.z.aenderung = true;
    expect((await t.lauf("export", "firma1", join(t.dir, "export"))).stderr).toContain("nicht eingelesen");
    expect(t.z.volumes.has("haben-firma1-db")).toBe(true);
    expect(t.aufrufe.filter((a) => / (rm|stop|disable) /.test(a))).toEqual([]);
  });

  it("löscht nach Sperren und Export alles außer Backup und dessen Passwort, ohne den Caddy anzuhalten", async () => {
    const ziel = join(t.dir, "export");
    t.z.volumes.add("haben-firma2-backups");
    expect((await t.lauf("entfernen", "firma2")).stderr).toContain("gibt es noch");
    await t.lauf("sperren", "firma2");
    expect((await t.lauf("export", "firma2", ziel)).stdout).toContain("geprüft");
    t.aufrufe.length = 0;
    expect((await t.lauf("loeschen", "firma2", "--ja")).status).toBe(0);
    expect([...t.z.volumes].filter((v) => v.includes("firma2") && !v.includes("backup"))).toEqual([]);
    expect(t.z.volumes.has("haben-firma2-backups")).toBe(true);
    expect([...t.z.secrets.keys()].filter((s) => s.includes("firma2"))).toEqual(["haben-firma2-restic-password"]);
    expect(t.dateien().filter((d) => d.includes("firma2"))).toEqual([]);
    expect(existsSync(join(t.basis, "firma2"))).toBe(false);
    expect(t.unit("haben-proxy-caddy")).not.toContain("firma2");
    expect(t.aufrufe.filter((a) => /(stop|restart) .*haben-proxy-caddy/.test(a))).toEqual([]);
    expect(t.z.dienste.has("haben-firma1-app")).toBe(true);
  });

  it("löscht auch selbst angelegte Secrets der Instanz, aber keine einer Instanz mit ähnlichem Namen", async () => {
    const pfad = join(t.units, "haben-firma2-app.container");
    t.schreiben(
      pfad,
      t
        .unit("haben-firma2-app")
        .replace(/^# (?=Secret=haben-firma2-storage-key)/m, "")
        .replace("[Container]", "[Container]\nSecret=gemeinsam,type=env"),
    );
    for (const s of ["haben-firma2-storage-key", "haben-firma2-x-auth-secret", "gemeinsam"]) t.z.secrets.set(s, "x");
    await t.lauf("sperren", "firma2");
    await t.lauf("export", "firma2", join(t.dir, "export"));
    t.z.kaputt.add("podman secret rm");
    const r = await t.lauf("loeschen", "firma2", "--ja");
    expect(r.stderr).toContain("haben-firma2-storage-key");
    const befehl = t.aufrufe.find((a) => a.startsWith("podman secret rm")) ?? "";
    expect(befehl.split(" ").slice(3)).toContain("haben-firma2-storage-key");
    expect(befehl).not.toMatch(/firma2-x|gemeinsam|restic/);
  });

  it("hebt den Caddy mit update --caddy an und räumt mit entfernen Reste am Caddy weg", async () => {
    const pfad = join(t.units, "haben-proxy-caddy.container");
    const soll = t.unit("haben-proxy-caddy");
    t.schreiben(pfad, soll.replace(/^Image=.*$/m, "Image=docker.io/library/caddy:2.0.0"));
    expect((await t.lauf("update", "--caddy")).status).toBe(0);
    expect(t.unit("haben-proxy-caddy")).toBe(soll);
    expect(t.aufrufe).toContain("systemctl --user restart haben-proxy-caddy");
    rmSync(join(t.basis, "firma2"), { recursive: true });
    t.z.volumes.delete("haben-firma2-db");
    expect((await t.lauf("entfernen", "firma2")).status).toBe(0);
    expect(t.unit("haben-proxy-caddy")).not.toContain("firma2");
  });

  /** Sperrt und exportiert firma2; danach nähme loeschen den Export an */
  async function exportiert(): Promise<void> {
    await t.lauf("sperren", "firma2");
    expect((await t.lauf("export", "firma2", join(t.dir, "export"))).status).toBe(0);
    t.aufrufe.length = 0;
  }
  /** Nichts von firma2 ist weg: Volumes, Einstellungen, Units und Schlüssel */
  function allesDa(): void {
    expect([...t.z.volumes]).toEqual(expect.arrayContaining(["haben-firma2-db", "haben-firma2-belege"]));
    expect(existsSync(join(t.basis, "firma2", "haben.env"))).toBe(true);
    expect(t.dateien()).toContain("haben-firma2-db.container");
    expect(t.z.secrets.has("haben-firma2-encryption-key")).toBe(true);
  }

  it.each<[string, () => unknown, string]>([
    ["eine gestoppte Datenbank", () => t.z.dienste.delete("haben-firma2-db"), "müssen laufen"],
    ["fremde Belege", () => (t.z.belege = "haben-firma1-belege"), "nicht eindeutig"],
    ["eine fremde Datenbank", () => t.z.secrets.set("haben-firma2-database-url", "postgres://a:b@haben-firma1-db:5432/haben"), "Datenbank dieser Instanz"],
    ["ein anderes Image unter demselben Tag", () => t.z.versionen.set("firma2", "8.9.9"), "stimmen nicht überein"],
  ])("exportiert und löscht nicht, wenn die Quelle nicht stimmt: %s", async (_, aendern, meldung) => {
    await exportiert();
    aendern();
    expect((await t.lauf("export", "firma2", join(t.dir, "zweiter"))).stderr).toContain(meldung);
    expect((await t.lauf("loeschen", "firma2", "--ja")).stderr).toContain(meldung);
    expect(t.aufrufe.filter((a) => /^podman (run|volume rm)|systemctl --user (stop|disable)/.test(a))).toEqual([]);
    allesDa();
  });

  it("erkennt den Export einer beschreibbaren Instanz nicht an, auch nicht nach dem Entsperren", async () => {
    expect((await t.lauf("export", "firma2", join(t.dir, "offen"))).stderr).toContain("erst sperren");
    expect((await t.lauf("loeschen", "firma2", "--ja")).stderr).toContain("Kein gültiger Vollexport");
    await exportiert();
    expect((await t.lauf("loeschen", "firma2")).stderr).toContain("--ja");
    await t.lauf("entsperren", "firma2");
    expect(existsSync(join(t.basis, "firma2", ".export.json"))).toBe(false);
    expect((await t.lauf("loeschen", "firma2", "--ja")).stderr).toContain("Kein gültiger Vollexport");
    allesDa();
  });

  it("erkennt einen gescheiterten Export nicht an und schreibt in kein gefülltes Verzeichnis", async () => {
    await t.lauf("sperren", "firma2");
    t.schreiben(join(t.dir, "voll", "datei"), "x");
    expect((await t.lauf("export", "firma2", join(t.dir, "voll"))).stderr).toContain("leeres Exportverzeichnis");
    t.z.kaputt.add("podman run");
    expect((await t.lauf("export", "firma2", join(t.dir, "export"))).stderr).toContain("Vollexport fehlgeschlagen");
    expect((await t.lauf("loeschen", "firma2", "--ja")).stderr).toContain("Kein gültiger Vollexport");
    allesDa();
  });

  it.each(["systemctl --user stop haben-firma2-app", "podman volume rm"])("behält alles, wenn beim Löschen %s scheitert", async (befehl) => {
    await exportiert();
    t.z.kaputt.add(befehl);
    expect((await t.lauf("loeschen", "firma2", "--ja")).status).toBe(1);
    allesDa();
  });

  it("überspringt beim Update gestoppte Instanzen und hält bei der ersten kranken App an", async () => {
    t.z.dienste.delete("haben-firma1-app");
    expect((await t.lauf("update", "firma1", "--version", "9.1.0")).stdout).toContain("gestoppt, übersprungen");
    expect(t.unit("haben-firma1-app")).toContain(":9.0.0");
    t.z.dienste.add("haben-firma1-app");
    t.z.kaputt.add("podman healthcheck run haben-firma1-app");
    expect((await t.lauf("update", "--version", "9.1.0")).stderr).toContain("nicht gesund");
    expect(t.aufrufe.indexOf("systemctl --user daemon-reload")).toBeLessThan(stelle("systemctl --user restart haben-firma1-db"));
    expect(t.aufrufe.indexOf("systemctl --user daemon-reload")).toBeGreaterThan(-1);
    expect(t.unit("haben-firma2-app")).toContain(":9.0.0");
  });

  it("aktualisiert nicht, wenn die laufende Version unbekannt oder der Zustand nicht lesbar ist", async () => {
    const pfad = join(t.units, "haben-firma1-app.container");
    t.schreiben(pfad, t.unit("haben-firma1-app").replace(":9.0.0", ":latest"));
    t.z.kaputt.add("podman exec haben-firma1-app haben status");
    expect((await t.lauf("update", "--version", "9.1.0")).stderr).toContain("unbekannt");
    t.z.kaputt = new Set(["systemctl --user show haben-firma1-app"]);
    expect((await t.lauf("update", "--version", "9.1.0")).stderr).toContain("meldet einen Fehler");
    expect(t.beimBackup).toEqual([]);
  });

  it("holt mit entfernen nach, was am Caddy scheiterte", async () => {
    await t.lauf("sperren", "firma2");
    await t.lauf("export", "firma2", join(t.dir, "export"));
    const reload = "podman exec haben-proxy-caddy caddy reload";
    t.z.kaputt.add(reload);
    expect((await t.lauf("loeschen", "firma2", "--ja")).stderr).toContain("entfernen firma2");
    t.z.kaputt.clear();
    t.aufrufe.length = 0;
    expect(await t.lauf("entfernen", "firma2")).toMatchObject({ status: 0, stderr: "" });
    expect(t.aufrufe.some((a) => a.startsWith(reload))).toBe(true);
    expect([...t.z.caddyNetze]).toEqual(["haben-proxy-firma1"]);
    expect(t.z.netze.has("haben-proxy-firma2")).toBe(false);
    expect(readdirSync(join(t.basis, "proxy", "sites"))).toEqual(["firma1.caddy"]);
  });

  it("löscht nicht, wenn sich nach dem Export etwas geändert hat oder fremde Dateien daliegen", async () => {
    await t.lauf("sperren", "firma2");
    await t.lauf("export", "firma2", join(t.dir, "export"));
    const env = join(t.basis, "firma2", "haben.env");
    t.schreiben(join(t.basis, "firma2", "notizen.txt"), "wichtig");
    expect((await t.lauf("loeschen", "firma2", "--ja")).stderr).toContain("Weitere Dateien");
    rmSync(join(t.basis, "firma2", "notizen.txt"));
    writeFileSync(env, `${readFileSync(env, "utf8")}NEU=1\n`);
    expect((await t.lauf("loeschen", "firma2", "--ja")).status).toBe(1);
    expect(t.z.volumes.has("haben-firma2-db")).toBe(true);
  });

  it("kennt portal nicht", async () => {
    expect((await t.lauf("portal")).stderr).toContain("nur mit Compose");
  });
});

it("nennt nach dem Löschen der letzten Instanz mit eigenem Proxy einen Befehl, der das Netz wirklich entfernt", async () => {
  await neu("firma1", "--eigener-proxy");
  await t.lauf("sperren", "firma1");
  await t.lauf("export", "firma1", join(t.dir, "export"));
  // Der eigene Proxy hängt noch im Netz
  t.z.kaputt.add("podman network rm haben-proxy-firma1");
  const r = await t.lauf("loeschen", "firma1", "--ja");
  expect(r.stderr).toContain("Die Instanz ist gelöscht");
  expect(r.stderr).toContain("Danach: podman network rm haben-proxy-firma1");
  // Ohne Instanz und Caddy ist die Basis leer, entfernen spräche dort mit Docker
  expect(r.stderr).not.toContain("entfernen firma1");
});

it("gibt dem Export Schlüssel, Einstellungen und Belege der App mit", () => {
  const unit =
    "Volume=haben-a-belege.volume:/b\n# Secret=aus\nSecret=haben-a-x,type=env,target=X\nEnvironmentFile=%h/haben.env\nReadOnly=true\nDropCapability=ALL\n";
  expect(laufArgumente(unit, "a", "/h").join(" ")).toBe(
    "--network haben-a --read-only -v haben-a-belege:/b --secret haben-a-x,type=env,target=X --env-file /h/haben.env --cap-drop ALL",
  );
});

it("liest und schreibt haben.env wie podman: Anführungszeichen und # gehören zum Wert", () => {
  const text = rohSetzen('# A=beispiel\nB="x" # y\n', "A", "Nord & Süd");
  expect(Object.fromEntries(rohWerte(text))).toEqual({ A: "Nord & Süd", B: '"x" # y' });
  expect(() => rohSetzen("", "A", "x\nB=1")).toThrow();
});
