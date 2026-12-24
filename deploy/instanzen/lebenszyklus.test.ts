import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bunAusfuehren } from "./ausfuehren.ts";
import { envWert } from "./env-datei.ts";
import { umgebung } from "./test-docker.ts";

let t: ReturnType<typeof umgebung>;
const dir = (name = "a") => join(t.basis, name);
const datei = (name: string) => join(dir(), name);
const ziel = () => join(t.dir, "export");
const env = () => readFileSync(datei(".env"), "utf8");
const ausgabe = () => t.lauf("export", "a", ziel());
const archiv = "Haben-2026-2026-12-01.zip";
const summen = "PRUEFSUMMEN.txt";
const merker = ".export.json";
const loeschen = () => t.lauf("loeschen", "a", "--ja");
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });

function exportDateien(ziel: string, fehlt: boolean) {
  const quelle = join(t.dir, "quelle");
  mkdirSync(join(quelle, "protokoll"), { recursive: true });
  const dateien = ["LIESMICH.txt", "protokoll/audit.csv", "protokoll/pruefwert.txt", "pruefsummen.sha256", "index.xml", ...(fehlt ? ["FEHLER.txt"] : [])];
  for (const name of dateien) writeFileSync(join(quelle, name), name);
  const zeilen = [archiv.replace("2026-", "2025-"), archiv].map((name) => {
    const pfad = join(ziel, name);
    execFileSync("zip", ["-q", pfad, ...dateien], { cwd: quelle });
    return `${createHash("sha256").update(readFileSync(pfad)).digest("hex")}  ${name}\n`;
  });
  writeFileSync(join(ziel, summen), zeilen.join(""));
}

let modus:
  | "neu"
  | "altes Image"
  | "alte Vorlage"
  | "kein Export"
  | "Lücke"
  | "nur Exit-Code"
  | "fremdes Projekt"
  | "falsches Backup"
  | "latest"
  | "anderes Image"
  | "abweichende Dateien"
  | "andere Datenbank"
  | "anderes Volume";
let container: string;
// Aus der Vorlage: Ein dort neues Volume, das loeschen nicht kennt, bliebe sonst unbemerkt liegen
const vorlage = Bun.YAML.parse(readFileSync(join(import.meta.dirname, "../compose.yml"), "utf8")) as { volumes: Record<string, unknown> };
const volumen = Object.keys(vorlage.volumes).map((v) => `haben-a_${v}`);
let befehle: string[];
function nachbau() {
  const docker = t.docker.ausfuehren;
  t.docker.ausfuehren = async (befehl, optionen) => {
    const aufruf = befehl.join(" ");
    befehle.push(aufruf);
    if (befehl[0] === "unzip") return bunAusfuehren(befehl, optionen);
    if (optionen.cwd === dir()) {
      if (aufruf === "docker compose config --format json")
        return ok(
          JSON.stringify({
            name: modus === "fremdes Projekt" ? "haben-b" : "haben-a",
            services: {
              app: {
                image: modus === "latest" ? "test/haben:latest" : "test/haben:10.0.0",
                environment:
                  modus === "alte Vorlage"
                    ? {}
                    : {
                        HABEN_READONLY: envWert(env(), "HABEN_READONLY") ?? "false",
                        DATABASE_URL: modus === "andere Datenbank" ? "postgres://haben@fremd:5432/haben" : "postgres://haben@db:5432/haben",
                      },
                volumes: [{ source: modus === "anderes Volume" ? "fremd" : "belege", type: "volume", target: "/var/lib/haben/belege" }],
              },
              db: { volumes: [{ source: "db", type: "volume", target: "/var/lib/postgresql/data" }] },
              backup: {
                environment: { RESTIC_REPOSITORY: "/backups" },
                volumes: [{ target: "/backups", source: modus === "falsches Backup" ? "belege" : "backups", type: "volume" }],
              },
            },
            volumes: Object.fromEntries(volumen.map((name) => [name.slice("haben-a_".length), { name }])),
          }),
        );
      if (aufruf === "docker compose exec -T app haben status --json" && modus !== "altes Image")
        return ok(JSON.stringify({ version: "10.0.0", readonly: envWert(env(), "HABEN_READONLY") === "true" }));
      if (aufruf === "docker compose up -d --no-deps app" || aufruf === "docker compose down") return ok();
      if (aufruf === "docker compose ps -q app db") return ok(`${container}\n${"b".repeat(64)}\n`);
      if (aufruf.startsWith("docker compose run ")) {
        if (modus === "kein Export") return { code: 2, stdout: "", stderr: "Aufruf: haben status" };
        if (modus !== "nur Exit-Code") exportDateien(realpathSync(ziel()), modus === "Lücke");
        return ok();
      }
    }
    if (aufruf === "docker compose config --hash *") return ok(`app ${(modus === "abweichende Dateien" ? "9" : "1").repeat(64)}\ndb ${"2".repeat(64)}`);
    if (aufruf.startsWith("docker image inspect ")) return ok(modus === "anderes Image" ? "sha256:fremd" : "sha256:gleich");
    if (aufruf.startsWith("docker inspect ") && aufruf.includes("config-hash"))
      return ok(`app ${"1".repeat(64)} sha256:gleich\ndb ${"2".repeat(64)} sha256:db`);
    if (aufruf.startsWith("docker inspect ")) return ok([realpathSync(dir()), realpathSync(dir())].join("\n"));
    if (aufruf.startsWith("docker volume ls ") && aufruf.endsWith("=haben-a")) return ok(volumen.join("\n"));
    return docker(befehl, optionen);
  };
}

beforeEach(async () => {
  t = umgebung();
  modus = "neu";
  container = "a".repeat(64);
  befehle = [];
  for (const name of ["a", "b"]) expect((await t.lauf("neu", name, `${name}.example.de`, "--version", "10.0.0")).status).toBe(0);
  nachbau();
});
afterEach(() => t.aufraeumen());

describe("sperren und entsperren", () => {
  it("ändert nur die ausgewählte App, behält den Hinweis und prüft nach dem Start", async () => {
    appendFileSync(datei(".env"), "HABEN_READONLY_HINWEIS='Für den Umzug'\n");
    const vorher = readFileSync(join(dir("b"), ".env"), "utf8");
    const r = await t.lauf("sperren", "a");
    expect(r.status, r.stderr).toBe(0);
    expect(envWert(env(), "HABEN_READONLY")).toBe("true");
    expect(envWert(env(), "HABEN_READONLY_HINWEIS")).toBe("Für den Umzug");
    expect(befehle.filter((b) => b.includes(" up "))).toEqual(["docker compose up -d --no-deps app"]);
    expect(befehle.at(-1)).toBe("docker compose exec -T app haben status --json");
    expect((await t.lauf("entsperren", "a")).status).toBe(0);
    expect(envWert(env(), "HABEN_READONLY")).toBe("false");
    expect(readFileSync(join(dir("b"), ".env"), "utf8")).toBe(vorher);
  });
  it.each(["altes Image", "alte Vorlage", "fremdes Projekt", "latest", "anderes Image"] as const)("verweigert ohne Änderung (%s)", async (fall) => {
    modus = fall;
    const vorher = env();
    expect((await t.lauf("sperren", "a")).status).toBe(1);
    expect(env()).toBe(vorher);
    expect(befehle.some((b) => b.includes(" up "))).toBe(false);
  });
});

async function gesperrt() {
  const r = await t.lauf("sperren", "a");
  expect(r.status, r.stderr).toBe(0);
}

async function vollstaendig() {
  await gesperrt();
  const r = await ausgabe();
  expect(r.status, r.stderr).toBe(0);
}

function unveraendert() {
  expect(befehle.filter((b) => / down|volume rm|network rm|caddy reload/.test(b))).toEqual([]);
  expect(existsSync(datei(".env"))).toBe(true);
  expect(existsSync(join(t.basis, "proxy/sites/a.caddy"))).toBe(true);
}

describe("Vollexport und Löschen", () => {
  it.each(["abweichende Dateien", "andere Datenbank", "anderes Volume"] as const)("exportiert keine fremden Daten (%s)", async (fall) => {
    await gesperrt();
    modus = fall;
    expect((await ausgabe()).status).toBe(1);
    expect(befehle.some((b) => b.includes(" run "))).toBe(false);
    expect((await loeschen()).status).toBe(1);
    unveraendert();
  });
  it("verhindert das Entsperren zwischen Exportprüfung und Löschen", async () => {
    await vollstaendig();
    const docker = t.docker.ausfuehren;
    let parallel: number | undefined;
    t.docker.ausfuehren = async (befehl, optionen) => {
      if (befehl.join(" ").startsWith("docker volume ls ")) parallel = (await t.lauf("entsperren", "a")).status;
      return docker(befehl, optionen);
    };
    expect((await loeschen()).status).toBe(0);
    expect(parallel).toBe(1);
  });
  it.each([["update", "a", "--version", "10.1.0"], ["firmen", "a", "b"], ["backup-zeit", "a", "07:15"], ["portal"]])(
    "verhindert eine Änderung durch %s zwischen Exportprüfung und Löschen (#945)",
    async (...args) => {
      if (args[0] === "portal") {
        t.eingabe("geheim");
        const r = await t.lauf(
          "portal",
          "portal.example.de",
          "--oidc-issuer",
          "https://auth.example.de",
          "--oidc-client-id",
          "portal",
          "--oidc-client-secret-stdin",
        );
        expect(r.status, r.stderr).toBe(0);
        appendFileSync(datei(".env"), "OIDC_ONLY=true\nOIDC_GROUP_INHABER=haben-a-inhaber\n");
      }
      await vollstaendig();
      const docker = t.docker.ausfuehren;
      const vorher = env();
      let parallel: number | undefined;
      let geaendert = false;
      t.docker.ausfuehren = async (befehl, optionen) => {
        if (befehl.join(" ").startsWith("docker volume ls ")) {
          parallel = (await t.lauf(...args)).status;
          geaendert = env() !== vorher;
        }
        if (befehl.join(" ") === "docker compose up -d" && optionen.cwd === dir()) container = "c".repeat(64);
        return docker(befehl, optionen);
      };
      const entfernen = await loeschen();
      expect({ parallel, loeschen: entfernen.status, geaendert, app: t.docker.z.gestartet.get("a") }).toEqual({
        parallel: 1,
        loeschen: 0,
        geaendert: false,
        app: "tristanteu/haben:10.0.0",
      });
    },
  );
  it("löscht weder ohne Export noch ohne Bestätigung", async () => {
    expect((await loeschen()).status).toBe(1);
    unveraendert();
    await vollstaendig();
    expect((await t.lauf("loeschen", "a")).stderr).toContain("--ja");
    unveraendert();
  });
  it("lässt im Schreibbetrieb einen Export zu, der nicht zum Löschen berechtigt", async () => {
    expect((await ausgabe()).status).toBe(0);
    expect(existsSync(join(ziel(), archiv))).toBe(true);
    await gesperrt();
    expect((await loeschen()).status).toBe(1);
    unveraendert();
  });
  it.each(["kein Export", "Lücke", "nur Exit-Code"] as const)("verweigert alte Images, fehlende Belege und leere Erfolge (%s)", async (fall) => {
    await gesperrt();
    modus = fall;
    const r = await ausgabe();
    expect(r.status).toBe(1);
    if (fall === "Lücke") expect(r.stderr).toContain("FEHLER.txt");
    expect((await loeschen()).status).toBe(1);
    unveraendert();
  });
  it("überschreibt nichts und legt den Export nie unter der Instanz ab", async () => {
    await gesperrt();
    mkdirSync(ziel());
    writeFileSync(join(ziel(), "fremd"), "andere Firma");
    expect((await ausgabe()).status).toBe(1);
    expect((await t.lauf("export", "a", datei("ausgabe"))).status).toBe(1);
    expect(existsSync(datei("ausgabe"))).toBe(false);
    expect(befehle.some((b) => b.includes(" run "))).toBe(false);
  });
  it.each([
    "Stammwechsel",
    "anderer Container",
    "entfernt",
    "Kopie",
    "Link",
    "geändert",
    "Prüfsumme",
    "entsperrt",
    "Backup im falschen Volume",
    "fremde Dateien",
  ])("prüft den Export vor dem Löschen erneut (%s)", async (fall) => {
    await vollstaendig();
    const zip = join(ziel(), archiv);
    if (fall === "Stammwechsel") appendFileSync(datei(".env"), "DOMAIN=neue.example.de\n");
    if (fall === "anderer Container") container = "c".repeat(64);
    if (fall === "entfernt") rmSync(zip);
    if (fall === "Kopie") {
      copyFileSync(datei(merker), join(dir("b"), merker));
      expect((await t.lauf("loeschen", "b", "--ja")).status).toBe(1);
      expect(existsSync(join(dir("b"), ".env"))).toBe(true);
      unveraendert();
      return;
    }
    if (fall === "Link") {
      const fremd = join(t.dir, "fremd.zip");
      copyFileSync(zip, fremd);
      rmSync(zip);
      symlinkSync(fremd, zip);
    }
    if (fall === "geändert") appendFileSync(zip, "x");
    if (fall === "Prüfsumme") writeFileSync(join(ziel(), summen), readFileSync(join(ziel(), summen), "utf8").split("\n").slice(1).join("\n"));
    if (fall === "entsperrt") expect((await t.lauf("entsperren", "a")).status).toBe(0);
    if (fall === "Backup im falschen Volume") modus = "falsches Backup";
    if (fall === "fremde Dateien") mkdirSync(datei("backups"));
    expect((await loeschen()).status, fall).toBe(1);
    unveraendert();
  });
  it("exportiert alle Jahre, entfernt nur die eigenen Datenvolumes und den eigenen Proxy-Eintrag, behält Backup und Export", async () => {
    await vollstaendig();
    expect(befehle.filter((b) => b.includes(" run "))).toEqual([
      `docker compose run --rm --no-deps -T -v ${realpathSync(ziel())}:/export --entrypoint haben app export /export`,
    ]);
    const r = await loeschen();
    expect(r.status, r.stderr).toBe(0);
    expect(befehle.filter((b) => b.includes(" down"))).toEqual(["docker compose down"]);
    const entfernt = befehle.filter((b) => b.startsWith("docker volume rm ")).flatMap((b) => b.split(" ").slice(3));
    expect(entfernt.sort()).toEqual(volumen.filter((v) => v !== "haben-a_backups").sort());
    expect(existsSync(dir())).toBe(false);
    expect(existsSync(dir("b"))).toBe(true);
    expect(existsSync(join(t.basis, "proxy/sites/a.caddy"))).toBe(false);
    expect(existsSync(join(t.basis, "proxy/sites/b.caddy"))).toBe(true);
    expect(readdirSync(ziel())).toHaveLength(3);
  });
  it("sagt nach dem Löschen nicht „nichts geändert“, wenn nur der gemeinsame Caddy übrig bleibt", async () => {
    await vollstaendig();
    const docker = t.docker.ausfuehren;
    t.docker.ausfuehren = async (befehl, optionen) =>
      optionen.cwd === join(t.basis, "proxy") && befehl.join(" ") === "docker compose ps -a --format json"
        ? { code: 1, stdout: "", stderr: "kaputt" }
        : docker(befehl, optionen);
    const r = await loeschen();
    expect(r.status).toBe(1);
    expect(existsSync(dir())).toBe(false);
    expect(r.stderr).toContain("entfernen a");
    expect(r.stderr).toContain("Die Instanz ist gelöscht");
    expect(r.stderr).not.toContain("nichts geändert");
  });
  it("verlangt nach gescheitertem Neueinlesen kein entfernen mehr, der Eintrag ist schon weg", async () => {
    await vollstaendig();
    const docker = t.docker.ausfuehren;
    t.docker.ausfuehren = async (befehl, optionen) => (befehl.includes("reload") ? { code: 1, stdout: "", stderr: "kaputt" } : docker(befehl, optionen));
    const r = await loeschen();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Zum Nachholen");
    expect(r.stderr).not.toContain("Danach: entfernen");
  });
});
