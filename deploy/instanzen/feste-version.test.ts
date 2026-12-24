/**
 * Feste Version statt latest (#3206): neu und update tragen die Version in compose.override.yml ein, laden sie vor
 * dem Start, update erst nach dem Backup und nie eine ältere als die laufende. Die Images liest der Nachbau wie
 * Compose (bilderAus mit Bun.YAML), nicht mit dem Code des Werkzeugs.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bilderAus, umgebung, VORLAGEN } from "./test-docker.ts";

let t: ReturnType<typeof umgebung>;
beforeEach(() => {
  t = umgebung();
});
afterEach(() => t.aufraeumen());

const dir = (name: string) => join(t.basis, name);
const override = (name: string) => readFileSync(join(dir(name), "compose.override.yml"), "utf8");
/** Wie `docker compose --profile "*" config --images`, nach Dienst */
const bilder = (name: string) => Object.fromEntries(bilderAus(dir(name), true));
const fest = (v: string) => ({
  app: `tristanteu/haben:${v}`,
  db: `tristanteu/haben-db:${v}`,
  backup: `tristanteu/haben-backup:${v}`,
  restore: `tristanteu/haben-backup:${v}`,
  caddy: expect.stringMatching(/^caddy:\d+\.\d+\.\d+$/),
});
const schritte = (name: string) => t.docker.aufrufe.filter((a) => a.startsWith(`${name} `)).map((a) => a.slice(name.length + 1));

/** compose.override.yml, wie neu sie vor #3206 schrieb: ohne image */
const ALTES_OVERRIDE = `# Angelegt von haben-instanzen.ts: eigener Caddy aus, App im eigenen Netz haben-proxy-firma1 zum Proxy als haben-firma1:3000
services:
  caddy:
    profiles: [eigener-proxy]
  app:
    networks:
      default:
      proxy:
        aliases: [haben-firma1]
    volumes:
      - /dev/null:/app/fints-produkt-id:ro
networks:
  proxy:
    external: true
    name: haben-proxy-firma1
`;

describe("neu", () => {
  it("--neueste trägt das neueste Release für alle Dienste fest ein, auch für den abgeschalteten Caddy", async () => {
    t.release({ tag_name: "v1.4.2" });
    expect((await t.lauf("neu", "firma1", "firma1.example.de", "--neueste")).status).toBe(0);
    expect(bilder("firma1")).toEqual(fest("1.4.2"));
    expect(Object.values(bilder("firma1")).filter((b) => b.endsWith(":latest") || b === "caddy:2")).toEqual([]);
    expect(t.abfragen).toEqual(["https://api.github.com/repos/Speicherstadt/haben/releases/latest"]);
    // Der eigene Caddy bleibt aus
    expect(bilderAus(dir("firma1")).has("caddy")).toBe(false);
  });

  it("nimmt ohne Schalter ebenfalls das neueste Release", async () => {
    t.release({ tag_name: "v1.4.2" });
    expect((await t.lauf("neu", "firma1", "firma1.example.de", "--nicht-starten")).status).toBe(0);
    expect(bilder("firma1")).toEqual(fest("1.4.2"));
  });

  it("nimmt auf einem Release-Tag des Checkouts diesen Tag, ohne GitHub zu fragen", async () => {
    t.docker.z.tag = "v1.3.0";
    t.release({ tag_name: "v1.4.2" });
    expect((await t.lauf("neu", "firma1", "firma1.example.de", "--neueste", "--nicht-starten")).status).toBe(0);
    expect(bilder("firma1")).toEqual(fest("1.3.0"));
    expect(t.abfragen).toEqual([]);
  });

  it("nimmt auch einen Release Candidate als Tag des Checkouts", async () => {
    t.docker.z.tag = "v1.5.0-rc.2";
    expect((await t.lauf("neu", "firma1", "firma1.example.de", "--nicht-starten")).status).toBe(0);
    expect(bilder("firma1")).toEqual(fest("1.5.0-rc.2"));
  });

  it("--version trägt genau diese Version ein und lädt sie vor dem ersten Start", async () => {
    expect((await t.lauf("neu", "firma1", "firma1.example.de", "--version", "1.2.3")).status).toBe(0);
    expect(bilder("firma1")).toEqual(fest("1.2.3"));
    expect(t.abfragen).toEqual([]);
    const s = schritte("firma1");
    expect(s.indexOf("compose pull --policy missing")).toBeGreaterThanOrEqual(0);
    expect(s.indexOf("compose pull --policy missing")).toBeLessThan(s.indexOf("compose up -d --wait db"));
    expect(t.docker.z.beimPull.get("firma1")).toBe("tristanteu/haben:1.2.3");
    expect(t.docker.z.gestartet.get("firma1")).toBe("tristanteu/haben:1.2.3");
  });

  it("up -d ohne das Werkzeug startet die eingetragene Version, auch wenn ein neueres latest geladen ist", async () => {
    await t.lauf("neu", "firma1", "firma1.example.de", "--version", "1.2.3");
    // Welches Image startet, legen die Dateien fest (bilderAus wie Compose); ein lokal geladenes neueres latest nähme
    // up -d nur, wenn eine Datei latest nennt. Mit echtem Docker prüft das der CI-Schritt „Mehrere Instanzen“
    await t.docker.ausfuehren(["docker", "compose", "up", "-d"], { cwd: dir("firma1"), env: {} });
    expect(t.docker.z.gestartet.get("firma1")).toBe("tristanteu/haben:1.2.3");
  });

  it("startet nicht, wenn die Version sich nicht laden lässt", async () => {
    t.docker.z.pullKaputt.add("firma1");
    const r = await t.lauf("neu", "firma1", "firma1.example.de", "--version", "1.2.3");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("1.2.3");
    expect(schritte("firma1").filter((s) => s.startsWith("compose up"))).toEqual([]);
  });

  it.each([["latest"], ["1.2"], ["1.2.3-beta"], ["x1.2.3"]])("lehnt --version %s ab, bevor etwas angelegt ist", async (v) => {
    const r = await t.lauf("neu", "firma1", "firma1.example.de", "--version", v);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("x.y.z");
    expect(existsSync(dir("firma1"))).toBe(false);
    expect(t.docker.aufrufe.filter((a) => a.includes(" compose "))).toEqual([]);
  });

  it("nimmt --caddy nicht an", async () => {
    const r = await t.lauf("neu", "firma1", "firma1.example.de", "--caddy");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--caddy gilt nur für update");
    expect(existsSync(dir("firma1"))).toBe(false);
  });

  it("nimmt --neueste und --version nicht zusammen", async () => {
    const r = await t.lauf("neu", "firma1", "firma1.example.de", "--neueste", "--version", "1.2.3");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--neueste oder --version");
  });

  it.each([[null], [{ tag_name: "v1.5.0-rc.1" }], [{ message: "API rate limit exceeded" }]])(
    "bricht ohne brauchbare Antwort von GitHub (%j) ab, ohne etwas anzulegen, und nennt --version",
    async (antwort) => {
      t.release(antwort);
      const r = await t.lauf("neu", "firma1", "firma1.example.de");
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("--version");
      expect(existsSync(dir("firma1"))).toBe(false);
    },
  );
});

describe("update", () => {
  /** Zwei laufende Instanzen auf 1.2.3 */
  const zwei = async () => {
    for (const n of ["firma1", "firma2"]) {
      await t.lauf("neu", n, `${n}.example.de`, "--version", "1.2.3", "--nicht-starten");
      t.docker.z.versionen.set(n, "1.2.3");
    }
    t.docker.aufrufe.length = 0;
  };

  it("trägt die neue Version erst nach dem Backup ein, lädt und startet sie", async () => {
    await zwei();
    const r = await t.lauf("update", "--version", "1.3.0");
    expect(r.status).toBe(0);
    for (const n of ["firma1", "firma2"]) {
      expect(t.docker.z.beimBackup.get(n), n).toBe("tristanteu/haben:1.2.3");
      expect(t.docker.z.beimPull.get(n), n).toBe("tristanteu/haben:1.3.0");
      expect(t.docker.z.gestartet.get(n), n).toBe("tristanteu/haben:1.3.0");
      expect(bilder(n), n).toEqual(fest("1.3.0"));
      expect(
        schritte(n).filter((s) => /backup\.sh|pull|up -d/.test(s)),
        n,
      ).toEqual(["compose exec -T backup backup.sh", "compose pull --policy missing", "compose up -d"]);
    }
  });

  it("lässt die alte Version in der Datei, wenn der pull scheitert, und hält an", async () => {
    await zwei();
    const vorher = override("firma1");
    t.docker.z.pullKaputt.add("firma1");
    const r = await t.lauf("update", "--version", "1.3.0");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("firma1");
    expect(r.stderr).toContain("1.2.3");
    expect(override("firma1")).toBe(vorher);
    expect(schritte("firma1")).not.toContain("compose up -d");
    expect(t.docker.aufrufe.some((a) => a.startsWith("firma2 compose exec -T backup"))).toBe(false);
  });

  it("lehnt eine Version älter als eine laufende ab, ohne etwas zu ändern", async () => {
    await zwei();
    t.docker.z.versionen.set("firma2", "1.4.0");
    const vorher = [override("firma1"), override("firma2")];
    const r = await t.lauf("update", "--version", "1.3.0");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("firma2");
    expect(r.stderr).toContain("1.4.0");
    expect([override("firma1"), override("firma2")]).toEqual(vorher);
    expect(t.docker.aufrufe.filter((a) => /backup\.sh| pull| up -d/.test(a))).toEqual([]);
  });

  it.each([["latest"], ["0.18"], ["1.4"], ["next"]])(
    "lehnt --version ab, ohne etwas zu ändern, wenn die App ihre Version nicht nennt und %s eingetragen ist",
    async (tag) => {
      await zwei();
      writeFileSync(join(dir("firma2"), "compose.override.yml"), override("firma2").replaceAll(":1.2.3", `:${tag}`));
      t.docker.z.statusFehler.set("firma2", { code: 1 });
      const vorher = [override("firma1"), override("firma2")];
      const r = await t.lauf("update", "--version", "1.3.0");
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("firma2");
      expect([override("firma1"), override("firma2")]).toEqual(vorher);
      expect(t.docker.aufrufe.filter((a) => /backup\.sh| pull| up -d/.test(a))).toEqual([]);
    },
  );

  it.each([0, 1])("bricht ohne bekannte Version und ohne App-Image vor dem ersten Backup ab (config mit Exit %i)", async (code) => {
    await zwei();
    t.docker.z.statusFehler.set("firma2", { code: 1 });
    t.release({ tag_name: "v1.4.2" });
    const docker = t.docker.ausfuehren;
    t.docker.ausfuehren = async (befehl, optionen) => {
      if (optionen.cwd === dir("firma2") && befehl.includes("--images")) return { code, stdout: "", stderr: "" };
      return docker(befehl, optionen);
    };
    const r = await t.lauf("update", "firma1", "firma2");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("kein Image");
    expect(t.docker.aufrufe.filter((a) => /backup\.sh| pull| up -d/.test(a))).toEqual([]);
  });

  it("nimmt ohne --version das neueste Release, wenn die App ihre Version nicht nennt und latest eingetragen ist", async () => {
    await zwei();
    writeFileSync(join(dir("firma2"), "compose.override.yml"), override("firma2").replaceAll(":1.2.3", ":latest"));
    t.docker.z.statusFehler.set("firma2", { code: 1 });
    t.release({ tag_name: "v1.4.2" });
    expect((await t.lauf("update")).status).toBe(0);
    expect(bilder("firma2")).toEqual(fest("1.4.2"));
  });

  it.each([["0.18"], ["next"]])("lehnt auch ohne --version ab, wenn die App ihre Version nicht nennt und %s eingetragen ist", async (tag) => {
    await zwei();
    writeFileSync(join(dir("firma2"), "compose.override.yml"), override("firma2").replaceAll(":1.2.3", `:${tag}`));
    t.docker.z.statusFehler.set("firma2", { code: 1 });
    t.release({ tag_name: "v1.4.2" });
    expect((await t.lauf("update")).status).toBe(1);
    expect(t.docker.aufrufe.filter((a) => /backup\.sh| pull| up -d/.test(a))).toEqual([]);
  });

  it.each([
    ["1.3.0-rc.2", "1.3.0", 0],
    ["1.3.0-rc.2", "1.3.0-rc.10", 0],
    ["1.3.0", "1.3.0-rc.2", 1],
    ["1.10.0", "1.9.9", 1],
  ])("ordnet Release Candidates ein: laufend %s, --version %s", async (laufend, ziel, status) => {
    await zwei();
    t.docker.z.versionen.set("firma1", laufend);
    expect((await t.lauf("update", "--version", ziel)).status).toBe(status);
  });

  it("nimmt ohne Schalter das neueste Release", async () => {
    await zwei();
    t.release({ tag_name: "v1.4.2" });
    expect((await t.lauf("update")).status).toBe(0);
    expect(bilder("firma1")).toEqual(fest("1.4.2"));
  });

  it("lässt eine Instanz, die schon auf der Version läuft und sie fest nennt, ohne Backup und Neustart", async () => {
    await zwei();
    const r = await t.lauf("update", "--version", "1.2.3");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("schon auf 1.2.3");
    expect(t.docker.aufrufe.filter((a) => /backup\.sh| pull| up -d/.test(a))).toEqual([]);
  });

  it("trägt in ein altes compose.override.yml ohne image die Version ein und lässt den Rest, wie er ist", async () => {
    await t.lauf("neu", "firma1", "firma1.example.de", "--nicht-starten");
    writeFileSync(join(dir("firma1"), "compose.override.yml"), ALTES_OVERRIDE);
    t.docker.z.versionen.set("firma1", "1.2.3");
    expect(bilder("firma1").app).toBe("tristanteu/haben:latest");
    expect((await t.lauf("update", "--version", "1.3.0")).status).toBe(0);
    expect(bilder("firma1")).toEqual(fest("1.3.0"));
    const ohneImage = (text: string) => text.split("\n").filter((z) => !/^\s+image:/.test(z) && !/^ {2}(db|backup|restore):$/.test(z));
    expect(ohneImage(override("firma1"))).toEqual(ohneImage(ALTES_OVERRIDE));
    const yaml = Bun.YAML.parse(override("firma1")) as { services: { app: { networks: unknown; volumes: unknown } } };
    expect(yaml.services.app.networks).toEqual({ default: null, proxy: { aliases: ["haben-firma1"] } });
    expect(yaml.services.app.volumes).toEqual(["/dev/null:/app/fints-produkt-id:ro"]);
  });

  it("behält die Registry eines Overrides aus dem Compose-Generator (GHCR) und zeigt dessen Version in status", async () => {
    // Override wie aus docs/assets/javascripts/compose-generator.js mit registry ghcr: image je Dienst unter ghcr.io/speicherstadt
    mkdirSync(dir("haben-ghcr"), { recursive: true });
    writeFileSync(join(dir("haben-ghcr"), "compose.yml"), readFileSync(join(VORLAGEN, "compose.yml"), "utf8"));
    writeFileSync(join(dir("haben-ghcr"), ".env"), "COMPOSE_PROJECT_NAME=haben-ghcr\nDOMAIN=ghcr.example.de\n");
    const images = { db: "haben-db", app: "haben", backup: "haben-backup", restore: "haben-backup" };
    const zeilen = Object.entries(images).flatMap(([dienst, image]) => [`  ${dienst}:`, `    image: ghcr.io/speicherstadt/${image}:1.2.3`]);
    writeFileSync(join(dir("haben-ghcr"), "compose.override.yml"), `services:\n${zeilen.join("\n")}\n`);
    t.docker.z.versionen.set("haben-ghcr", "1.2.3");
    expect((await t.lauf("update", "--version", "1.3.0")).status).toBe(0);
    expect(bilder("haben-ghcr")).toEqual({
      app: "ghcr.io/speicherstadt/haben:1.3.0",
      db: "ghcr.io/speicherstadt/haben-db:1.3.0",
      backup: "ghcr.io/speicherstadt/haben-backup:1.3.0",
      restore: "ghcr.io/speicherstadt/haben-backup:1.3.0",
      caddy: expect.stringMatching(/^caddy:\d+\.\d+\.\d+$/),
    });
    expect((await t.lauf("status")).stdout.split("\n")[1]).toMatch(/^haben-ghcr\s+ghcr\.example\.de\s+1\.2\.3\s+1\.3\.0\s/);
  });

  it("nimmt für fehlende Dienste die Registry der vorhandenen Zeilen", async () => {
    mkdirSync(dir("haben-ghcr"), { recursive: true });
    writeFileSync(join(dir("haben-ghcr"), "compose.yml"), readFileSync(join(VORLAGEN, "compose.yml"), "utf8"));
    writeFileSync(join(dir("haben-ghcr"), ".env"), "COMPOSE_PROJECT_NAME=haben-ghcr\nDOMAIN=ghcr.example.de\n");
    writeFileSync(join(dir("haben-ghcr"), "compose.override.yml"), "services:\n  app:\n    image: ghcr.io/speicherstadt/haben:1.2.3\n");
    t.docker.z.versionen.set("haben-ghcr", "1.2.3");
    expect((await t.lauf("update", "--version", "1.3.0")).status).toBe(0);
    expect(bilder("haben-ghcr").db).toBe("ghcr.io/speicherstadt/haben-db:1.3.0");
  });

  it("legt für eine Instanz von Hand ohne compose.override.yml eine an", async () => {
    mkdirSync(dir("haben-alt"), { recursive: true });
    writeFileSync(join(dir("haben-alt"), "compose.yml"), readFileSync(join(VORLAGEN, "compose.yml"), "utf8"));
    writeFileSync(join(dir("haben-alt"), ".env"), "COMPOSE_PROJECT_NAME=haben-alt\nDOMAIN=alt.example.de\n");
    t.docker.z.versionen.set("haben-alt", "1.2.3");
    expect((await t.lauf("update", "--version", "1.3.0")).status).toBe(0);
    expect(bilder("haben-alt")).toEqual(fest("1.3.0"));
  });

  it("aktualisiert eine Instanz mit einem eigenen Dienst ohne feste Version, etwa Ollama aus der Doku, und warnt nicht davor", async () => {
    // docs/installation-anbindungen.md, „Ollama als eigener Container“: image: ollama/ollama:latest in compose.override.yml
    await zwei();
    const datei = join(dir("firma1"), "compose.override.yml");
    writeFileSync(datei, override("firma1").replace("services:\n", "services:\n  ollama:\n    image: ollama/ollama:latest\n"));
    const r = await t.lauf("update", "--version", "1.3.0");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(bilder("firma1")).toEqual({ ...fest("1.3.0"), ollama: "ollama/ollama:latest" });
    expect((await t.lauf("status")).stderr).toBe("");
  });

  it("legt bei einer Instanz von Hand keine compose.override.yml an, wenn der pull scheitert", async () => {
    mkdirSync(dir("haben-alt"), { recursive: true });
    writeFileSync(join(dir("haben-alt"), "compose.yml"), readFileSync(join(VORLAGEN, "compose.yml"), "utf8"));
    writeFileSync(join(dir("haben-alt"), ".env"), "COMPOSE_PROJECT_NAME=haben-alt\nDOMAIN=alt.example.de\n");
    t.docker.z.versionen.set("haben-alt", "1.2.3");
    t.docker.z.pullKaputt.add("haben-alt");
    expect((await t.lauf("update", "--version", "1.3.0")).status).toBe(1);
    expect(existsSync(join(dir("haben-alt"), "compose.override.yml"))).toBe(false);
  });

  it("stellt die Datei wieder her und lädt nichts, wenn Compose sie nach dem Eintragen nicht lesen kann", async () => {
    await zwei();
    const vorher = override("firma1");
    t.docker.z.configKaputt.add("firma1");
    const r = await t.lauf("update", "--version", "1.3.0");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("firma1");
    expect(override("firma1")).toBe(vorher);
    expect(schritte("firma1").filter((s) => / pull|up -d/.test(` ${s}`))).toEqual([]);
  });

  it("nimmt --version nur in der Form x.y.z", async () => {
    await zwei();
    const r = await t.lauf("update", "--version", "latest");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("x.y.z");
    expect(t.docker.aufrufe.filter((a) => /backup\.sh| pull| up -d/.test(a))).toEqual([]);
  });
});

describe("update --caddy", () => {
  const zwei = async () => {
    for (const n of ["firma1", "firma2"]) await t.lauf("neu", n, `${n}.example.de`);
  };
  const proxyCompose = () => join(t.basis, "proxy", "compose.yml");

  it("hebt den gemeinsamen Caddy auf die feste Version an, mit allen Netzen der Instanzen", async () => {
    await zwei();
    writeFileSync(proxyCompose(), readFileSync(proxyCompose(), "utf8").replace(/image: caddy:\S+/, "image: caddy:2"));
    const erzeugt = t.docker.z.caddyErzeugt;
    t.docker.aufrufe.length = 0;
    const r = await t.lauf("update", "--caddy");
    expect(r.status).toBe(0);
    expect(bilderAus(join(t.basis, "proxy")).get("caddy")).toMatch(/^caddy:\d+\.\d+\.\d+$/);
    expect(t.docker.z.caddyErzeugt).toBe(erzeugt + 1);
    expect([...t.docker.z.caddyNetze].sort()).toEqual(["haben-proxy-firma1", "haben-proxy-firma2"]);
    // Keine Instanz angefasst
    expect(t.docker.aufrufe.filter((a) => a.startsWith("firma"))).toEqual([]);
  });

  it("lässt compose.yml und den Container, wie sie sind, wenn sich das Image nicht laden lässt", async () => {
    await zwei();
    writeFileSync(proxyCompose(), readFileSync(proxyCompose(), "utf8").replace(/image: caddy:\S+/, "image: caddy:2"));
    const vorher = readFileSync(proxyCompose(), "utf8");
    const erzeugt = t.docker.z.caddyErzeugt;
    t.docker.z.pullKaputt.add("proxy");
    const r = await t.lauf("update", "--caddy");
    expect(r.status).toBe(1);
    expect(readFileSync(proxyCompose(), "utf8")).toBe(vorher);
    expect(t.docker.z.caddyErzeugt).toBe(erzeugt);
  });

  it("baut einen Caddy, der schon auf der Version steht, nicht neu auf", async () => {
    await zwei();
    const erzeugt = t.docker.z.caddyErzeugt;
    const r = await t.lauf("update", "--caddy");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/schon auf caddy:\d+\.\d+\.\d+/);
    expect(t.docker.z.caddyErzeugt).toBe(erzeugt);
  });

  it("nimmt --caddy nicht zusammen mit einer Version", async () => {
    expect((await t.lauf("update", "--caddy", "--version", "1.2.3")).stderr).toContain("--caddy");
  });

  it("meldet, wenn es keinen gemeinsamen Caddy gibt", async () => {
    rmSync(join(t.basis, "proxy"), { recursive: true, force: true });
    const r = await t.lauf("update", "--caddy");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("gemeinsamen Caddy");
  });
});

describe("status", () => {
  it("zeigt die eingetragene Version neben der laufenden und warnt vor latest", async () => {
    await t.lauf("neu", "firma1", "firma1.example.de", "--version", "1.2.3", "--nicht-starten");
    await t.lauf("neu", "firma2", "firma2.example.de", "--nicht-starten");
    writeFileSync(join(dir("firma2"), "compose.override.yml"), ALTES_OVERRIDE.replaceAll("firma1", "firma2"));
    writeFileSync(
      join(t.basis, "proxy", "compose.yml"),
      readFileSync(join(t.basis, "proxy", "compose.yml"), "utf8").replace(/image: caddy:\S+/, "image: caddy:2"),
    );
    const r = await t.lauf("status");
    expect(r.status).toBe(0);
    const zeilen = r.stdout.split("\n");
    expect(zeilen[0]).toMatch(/^Instanz\s+Domain\s+Version\s+Eingetragen\s+Erreichbar\s/);
    expect(zeilen[1]).toMatch(/^firma1\s+firma1\.example\.de\s+9\.9\.9\s+1\.2\.3\s+ja\s/);
    expect(zeilen[2]).toMatch(/^firma2\s+firma2\.example\.de\s+9\.9\.9\s+latest\s+ja\s/);
    expect(r.stderr).toContain("firma2");
    expect(r.stderr).toContain("tristanteu/haben:latest");
    expect(r.stderr).not.toContain("firma1:");
    expect(r.stderr).toContain("update --caddy");
  });
});
