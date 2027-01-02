import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testClient } from "./test-db-client.ts";
import { createTestDatabase, dropAbandonedRuns, dropRun, ensureRun, holdRun, isForeignDatabase, startRun } from "./test-db-lauf.ts";
import { withDatabase } from "./test-db-url.ts";
import { testDatabaseUrl } from "./test-umgebung.ts";

// Eine Datenbank, die ein Test an createTestDatabase vorbei anlegt, trägt keine Kennung und bliebe nach dem Lauf stehen
it("legt Testdatenbanken nur über createTestDatabase an", () => {
  const ordner = ["apps/web/src", "apps/web/e2e", "scripts"].map((pfad) => fileURLToPath(new URL(`../../../../${pfad}/`, import.meta.url)));
  const dateien = ordner.flatMap((wurzel) =>
    readdirSync(wurzel, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".ts"))
      .map((name) => wurzel + name),
  );
  const treffer = dateien.filter((datei) => /[`"']\s*create database /.test(readFileSync(datei, "utf8")));
  expect(treffer.map((datei) => datei.replace(/.*\/server\//, ""))).toEqual(["test-db-lauf.ts"]);
});

// Testläufe ließen ihre Datenbanken auf dem gemeinsamen Testserver stehen (Anfang Januar 2027: 713 Datenbanken, 20 GB)
describe.skipIf(!testDatabaseUrl)("Testdatenbanken gehören einem Lauf (Postgres)", () => {
  const url = testDatabaseUrl!;
  // Zufällig, damit das Aufräumen nach jedem Test nur löscht, was diese Datei angelegt hat
  const name = (kurz: string) => `haben_lauf_${zufall}_${kurz}`;
  const zufall = crypto.randomUUID().slice(0, 8);
  let admin: postgres.Sql;
  let run: string;
  const kinder: ChildProcess[] = [];

  /** Die Datenbanken dieser Datei, die es gerade gibt */
  const vorhanden = async () =>
    (
      await admin<{ kurz: string }[]>`select substr(datname, ${name("").length + 1}::int) as kurz from pg_database
      where starts_with(datname, ${name("")}) order by 1`
    ).map((zeile) => zeile.kurz);

  /** Die Sperren auf den Lauf des Tests */
  const sperren = () => admin<{ pid: number }[]>`select pid from pg_locks where locktype = 'advisory' and granted
    and mode = 'ShareLock' and objid = (hashtext(${run})::bigint & 4294967295)::oid`;

  /** Ein anderer Testlauf als eigener Prozess, der `id` sperrt, bis er beendet wird */
  async function andererLauf(id: string): Promise<ChildProcess> {
    const modul = JSON.stringify(fileURLToPath(new URL("./test-db-lauf.ts", import.meta.url)));
    const code = `const { holdRun } = await import(${modul}); await holdRun(${JSON.stringify(url)}, ${JSON.stringify(id)}); console.log("gesperrt");`;
    const kind = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    kinder.push(kind);
    await once(kind.stdout!, "data");
    return kind;
  }

  async function abbrechen(kind: ChildProcess) {
    kind.kill("SIGKILL");
    await once(kind, "exit");
  }

  /** Der Server merkt das Ende der Verbindung kurz nach dem Prozess */
  const nachAufraeumen = (erwartet: string[]) =>
    vi.waitFor(
      async () => {
        await dropAbandonedRuns(url);
        expect(await vorhanden()).toEqual(erwartet);
      },
      { timeout: 20_000, interval: 100 },
    );

  beforeAll(() => {
    admin = testClient(process.env.TEST_DATABASE_URL!, { max: 1 });
  });
  beforeEach(() => {
    run = crypto.randomUUID();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const kind of kinder.splice(0)) kind.kill("SIGKILL");
    for (const kurz of await vorhanden()) await admin`drop database if exists ${admin(name(kurz))} with (force)`;
  });
  afterAll(() => admin?.end());

  // Ohne Sperre hielte ein Lauf, der daneben startet, die Datenbanken für Reste und löschte sie mitten im Test
  it("löscht am Ende nur die Datenbanken des Laufs, auch mit offener Verbindung", async () => {
    const fremd = crypto.randomUUID();
    const sperren = [await holdRun(url, run), await holdRun(url, fremd)];
    await createTestDatabase(url, name("a"), { run });
    await createTestDatabase(url, name("b"), { run, template: name("a") });
    await createTestDatabase(url, name("fremd"), { run: fremd });
    await createTestDatabase(url, name("ohne"), { run: null });
    const offen = testClient(withDatabase(url, name("a")), { max: 1 });
    await offen`select 1`;
    await dropRun(url, run);
    expect(await vorhanden()).toEqual(["fremd", "ohne"]);
    await offen.end();
    for (const freigeben of sperren) await freigeben();
  });

  it("räumt nach einem abgebrochenen Lauf auf, lässt einen laufenden und Ungekennzeichnetes aber stehen", async () => {
    const laufend = crypto.randomUUID();
    const kind = await andererLauf(run);
    await andererLauf(laufend);
    await createTestDatabase(url, name("abgebrochen"), { run });
    await createTestDatabase(url, name("laufend"), { run: laufend });
    await createTestDatabase(url, name("ohne"), { run: null });
    await dropAbandonedRuns(url);
    expect(await vorhanden()).toEqual(["abgebrochen", "laufend", "ohne"]);
    await abbrechen(kind);
    await nachAufraeumen(["laufend", "ohne"]);
  }, 30_000);

  it("lässt Reste stehen, solange noch ein Server mit ihnen verbunden ist, und löscht sie danach", async () => {
    const freigeben = await holdRun(url, run);
    await createTestDatabase(url, name("server"), { run });
    const server = testClient(withDatabase(url, name("server")), { max: 1 });
    await server`select 1`;
    await freigeben();
    await dropAbandonedRuns(url);
    expect(await vorhanden()).toEqual(["server"]);
    await server.end();
    await nachAufraeumen([]);
  }, 30_000);

  it("übernimmt den Namen eines abgebrochenen Laufs, ohne dass dessen Aufräumen die neue Datenbank löscht", async () => {
    const neu = crypto.randomUUID();
    const release = await holdRun(url, neu);
    try {
      await createTestDatabase(url, name("a"), { run });
      await createTestDatabase(url, name("a"), { run: neu });
      await dropRun(url, run);
      await dropAbandonedRuns(url);
      expect(await vorhanden()).toEqual(["a"]);
    } finally {
      await release();
    }
  });

  it("nimmt einem laufenden Lauf keine Datenbank weg und lehnt Namen ab, die Postgres kürzen würde", async () => {
    const release = await holdRun(url, run);
    try {
      await createTestDatabase(url, name("a"), { run });
      await expect(createTestDatabase(url, name("a"))).rejects.toThrow("gehört einem Testlauf, der noch läuft");
      expect(await vorhanden()).toEqual(["a"]);
      await expect(createTestDatabase(url, "x".repeat(64))).rejects.toThrow("zu lang");
    } finally {
      await release();
    }
  });

  it("hält einen Lauf nicht für abgebrochen, dessen Verbindung gerade abbrach", async () => {
    const abgebrochen = await holdRun(url, run);
    await createTestDatabase(url, name("a"), { run });
    await abgebrochen();
    const aufraeumen = dropAbandonedRuns(url);
    await new Promise((weiter) => setTimeout(weiter, 500));
    const release = await holdRun(url, run);
    try {
      await aufraeumen;
      expect(await vorhanden()).toEqual(["a"]);
    } finally {
      await release();
    }
  }, 30_000);

  it("sperrt nach einem Ausfall des Servers wieder, bevor der Lauf als abgebrochen gilt", async () => {
    const ziel = new URL(url);
    const verbindungen = new Set<Socket>();
    let erreichbar = true;
    const umweg = createServer((client) => {
      if (!erreichbar) return client.destroy();
      const server = connect(Number(ziel.port || 5432), ziel.hostname);
      for (const [socket, gegenseite] of [
        [client, server],
        [server, client],
      ] as const) {
        verbindungen.add(socket);
        socket.on("error", () => {}).on("close", () => gegenseite.destroy());
        socket.pipe(gegenseite);
      }
    });
    await once(umweg.listen(0, "127.0.0.1"), "listening");
    const ueberUmweg = Object.assign(new URL(url), { hostname: "127.0.0.1", port: String((umweg.address() as AddressInfo).port) });
    const release = await holdRun(ueberUmweg.toString(), run);
    try {
      erreichbar = false;
      for (const socket of verbindungen) socket.destroy();
      await new Promise((weiter) => setTimeout(weiter, 5_000));
      expect(await sperren()).toEqual([]);
      erreichbar = true;
      // Ohne Datenbank: Ein gleichzeitiger anderer Lauf löschte sie während des Ausfalls zu Recht. Die Frist liegt unter GRACE_MS
      await vi.waitFor(async () => expect(await sperren()).toHaveLength(1), { timeout: 1_000, interval: 50 });
    } finally {
      await release();
      for (const socket of verbindungen) socket.destroy();
      umweg.close();
    }
  }, 30_000);

  it("sperrt nach einem Verbindungsabbruch wieder", async () => {
    const release = await holdRun(url, run);
    try {
      const [vorher] = await sperren();
      await admin`select pg_terminate_backend(${vorher!.pid})`;
      await vi.waitFor(
        async () => {
          const jetzt = await sperren();
          expect(jetzt).toHaveLength(1);
          expect(jetzt[0]!.pid).not.toBe(vorher!.pid);
        },
        { timeout: 10_000, interval: 50 },
      );
    } finally {
      await release();
    }
    await vi.waitFor(async () => expect(await sperren()).toEqual([]));
  }, 30_000);

  it("löscht als äußerer Lauf am Ende, als innerer nicht", async () => {
    vi.stubEnv("HABEN_TEST_LAUF", "");
    const endeAussen = await startRun(url);
    await createTestDatabase(url, name("a"));
    const endeInnen = await startRun(url);
    await endeInnen();
    expect(await vorhanden()).toEqual(["a"]);
    await endeAussen();
    expect(await vorhanden()).toEqual([]);
    expect(process.env.HABEN_TEST_LAUF || undefined).toBeUndefined();
  });

  it("lässt mit HABEN_TEST_DB_BEHALTEN=1 alles ungekennzeichnet stehen", async () => {
    vi.stubEnv("HABEN_TEST_LAUF", "");
    vi.stubEnv("HABEN_TEST_DB_BEHALTEN", "1");
    const ende = await startRun(url);
    expect(ensureRun()).toBeUndefined();
    await createTestDatabase(url, name("a"));
    await ende();
    await dropAbandonedRuns(url);
    expect(await vorhanden()).toEqual(["a"]);
    expect(await isForeignDatabase(withDatabase(url, name("a")))).toBe(true);
  });
});
