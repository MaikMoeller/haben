import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { compileMockEric } from "../test-fixtures/mock-eric.ts";
import { buildNachrichtXml } from "./nachricht.ts";
import { buildPostfachAnfrageXml, buildPostfachBestaetigungXml } from "./postfach.ts";
import { EricProcessClient, workerEnvironment } from "./process-client.ts";
import { buildUstvaXml, TEST_HERSTELLER_ID } from "./xml.ts";

const fixtures = fileURLToPath(new URL("../test-fixtures/", import.meta.url));
const stub = (name: string, timeoutMs?: number) =>
  new EricProcessClient({ ericHome: "/opt/eric", workerPath: join(fixtures, `worker-${name}.mjs`), timeoutMs });

const xml = (test = true) =>
  buildUstvaXml({
    period: { year: 2026, month: 2 },
    steuernummer13: "9198011310010",
    figures: { kz81: 100_000, kz86: 0, kz66: 0, kz83: 19_000 },
    datenlieferant: { name: "A", strasse: "B", plz: "1", ort: "C" },
    herstellerId: TEST_HERSTELLER_ID,
    produktVersion: "0.1.0",
    test,
  });

/**
 * Eigener Temp-Ordner für einen Test, auf den `tmpdir()` bis zu dessen Ende zeigt. Alle Worker eines Vitest-Laufs teilen sich
 * einen Temp-Ordner; eine Aufräumprüfung dort sähe auch die Ordner paralleler Tests (#2639). Das Präfix beginnt bewusst
 * nicht mit `haben-eric-`, dem Präfix des Clients.
 */
function eigenerTempOrdner(): string {
  const dir = mkdtempSync(join(tmpdir(), "haben-elster-test-"));
  vi.stubEnv("TMPDIR", dir);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

describe("workerEnvironment", () => {
  it("entfernt Schlüssel, Zugangsdaten und die Datenbankadresse, lässt den Rest unverändert", () => {
    const env = workerEnvironment({
      PATH: "/usr/bin",
      LANG: "de_DE.UTF-8",
      ERIC_HOME: "/opt/eric",
      ERIC_WORKER_COMMAND: "qemu-x86_64",
      DATABASE_URL: "postgres://haben:geheim@db/haben",
      BETTER_AUTH_SECRET: "a",
      HABEN_ENCRYPTION_KEY: "b",
      HABEN_SETUP_CODE: "c",
      ANTHROPIC_API_KEY: "d",
      EXTRACTION_API_KEY: "e",
      OIDC_CLIENT_SECRET: "f",
      ENABLE_BANKING_KEY: "g",
      ENABLE_BANKING_KEY_FILE: "/run/secrets/enablebanking.pem",
      RESTIC_PASSWORD: "h",
      // Pfade der Secrets als Dateien (<NAME>_FILE)
      DATABASE_URL_FILE: "/run/secrets/database-url",
      BETTER_AUTH_SECRET_FILE: "/run/secrets/auth-secret",
      HABEN_ENCRYPTION_KEY_FILE: "/run/secrets/encryption-key",
      HABEN_SETUP_CODE_FILE: "/run/secrets/setup-code",
    });
    expect(env).toEqual({ PATH: "/usr/bin", LANG: "de_DE.UTF-8", ERIC_HOME: "/opt/eric", ERIC_WORKER_COMMAND: "qemu-x86_64" });
  });

  it("entfernt auch weitere Datenbankadressen mit Zugangsdaten (Migration, Tests)", () => {
    const env = workerEnvironment({
      PATH: "/usr/bin",
      MIGRATION_DATABASE_URL: "postgres://haben:eigentuemer@db/haben",
      TEST_DATABASE_URL: "postgres://haben:haben@localhost:5432/haben_test",
      E2E_DATABASE_URL: "postgres://haben:haben@localhost:5432/haben_e2e",
    });
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  it("entfernt den Zugang des Systemversands samt Dateipfad: Die Adresse enthält Benutzername und Passwort", () => {
    const env = workerEnvironment({
      PATH: "/usr/bin",
      HABEN_SYSTEM_SMTP_URL: "smtps://nutzer:geheim@smtp.example",
      HABEN_SYSTEM_SMTP_URL_FILE: "/run/secrets/system-smtp",
    });
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  it("entfernt jede Adresse eines Dienstes: Sie kann Benutzername und Passwort enthalten", () => {
    const env = workerEnvironment({
      PATH: "/usr/bin",
      LAYOUTS_PACKAGES_URL: "https://nutzer:geheim@pakete.example",
      LEXOFFICE_API_URL: "https://nutzer:geheim@lexoffice.example",
      SEVDESK_API_URL: "https://nutzer:geheim@sevdesk.example",
    });
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  it("entfernt die Einstellungen der KI-Auslesung: Adresse, Zusatzfelder und Kopfzeilen können Zugangsdaten enthalten", () => {
    const env = workerEnvironment({
      PATH: "/usr/bin",
      EXTRACTION_BASE_URL: "https://nutzer:geheim@ki.example/v1",
      EXTRACTION_EXTRA_BODY: '{"user":"geheim"}',
      // Liest das SDK von Anthropic selbst
      ANTHROPIC_BASE_URL: "https://nutzer:geheim@ki.example",
      ANTHROPIC_CUSTOM_HEADERS: "Authorization: Basic geheim",
    });
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  it("der gestartete Worker erbt die Schlüssel der App nicht", async () => {
    vi.stubEnv("HABEN_ENCRYPTION_KEY", "nicht-an-den-worker");
    vi.stubEnv("DATABASE_URL", "postgres://haben:geheim@db/haben");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { envNames } = JSON.parse((await stub("answer").validate(xml())).responseXml) as { envNames: string[] };
    expect(envNames).toContain("PATH");
    expect(envNames).not.toContain("HABEN_ENCRYPTION_KEY");
    expect(envNames).not.toContain("DATABASE_URL");
  });

  it("der Worker lädt die Schlüssel auch nicht aus einer .env neben sich", async () => {
    const dir = mkdtempSync(join(tmpdir(), "haben-worker-env-"));
    try {
      copyFileSync(join(fixtures, "worker-answer.mjs"), join(dir, "worker-answer.mjs"));
      writeFileSync(join(dir, ".env"), "HABEN_ENCRYPTION_KEY=aus-der-env-datei\nDATABASE_URL=postgres://haben:geheim@db/haben\n");
      const client = new EricProcessClient({ ericHome: "/opt/eric", workerPath: join(dir, "worker-answer.mjs") });
      const { envNames } = JSON.parse((await client.validate(xml())).responseXml) as { envNames: string[] };
      expect(envNames).toContain("PATH");
      expect(envNames).not.toContain("HABEN_ENCRYPTION_KEY");
      expect(envNames).not.toContain("DATABASE_URL");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("EricProcessClient mit Stub-Worker", () => {
  it("reicht die Antwort des Workers durch", async () => {
    const result = await stub("answer").validate(xml());
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.responseXml)).toMatchObject({
      config: { ericHome: "/opt/eric" },
      op: "validate",
      datenartVersion: "UStVA_2026",
    });
  });

  it("legt die ERiC-Logs ohne ERIC_LOG_DIR ins Temp-Verzeichnis des Aufrufs, das danach gelöscht wird", async () => {
    const dir = eigenerTempOrdner();
    const result = await stub("answer").validate(xml());
    const { logDir } = JSON.parse(result.responseXml).config as { logDir: string };
    expect(logDir.startsWith(join(dir, "haben-eric-"))).toBe(true);
    expect(existsSync(logDir)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    const fest = new EricProcessClient({ ericHome: "/opt/eric", logDir: "/var/log/eric", workerPath: join(fixtures, "worker-answer.mjs") });
    expect(JSON.parse((await fest.validate(xml())).responseXml).config.logDir).toBe("/var/log/eric");
  });

  it("legt das Zertifikat mit 0600 ab, liest das PDF und räumt auf", async () => {
    const dir = eigenerTempOrdner();
    const result = await stub("answer").send(xml(), new Uint8Array([1, 2, 3]), "1234", { test: true });
    expect(result.ok).toBe(true);
    expect(result.transferTicket).toBe("stub-ticket");
    expect(JSON.parse(result.responseXml)).toMatchObject({ op: "send", certMode: 0o600, pinOk: true });
    expect(Buffer.from(result.pdf!).toString()).toBe("%PDF-stub");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("meldet Abstürze mit Signal", async () => {
    const dir = eigenerTempOrdner();
    const result = await stub("crash").send(xml(), new Uint8Array([1]), "1234", { test: true });
    expect(result).toMatchObject({ ok: false, code: -1 });
    expect(result.message).toMatch(/^ERiC-Prozess abgestürzt \(Signal SIGSEGV\)/);
    expect(readdirSync(dir)).toEqual([]);
  });

  // Ein abgestürzter Bun-Prozess hinterlässt einen Core-Dump von mehreren GB (reservierter Speicher). Wo ein
  // Dienst ihn über eine Pipe annimmt (apport, systemd-coredump auf Ubuntu), dauert das Sekunden bis Minuten,
  // bis der Absturz gemeldet wird; ERiC kann bei jeder Übermittlung abstürzen.
  it("startet den Worker ohne Core-Dump, auch wenn der Elternprozess welche erlaubt", () => {
    const script = join(fixtures, "client-core-limit.ts");
    const out = execFileSync("/bin/sh", ["-c", 'ulimit -c unlimited && exec "$0" "$1"', process.execPath, script], { encoding: "utf8" });
    expect(out).toBe("0");
  });

  it("meldet ein Ende ohne Antwort mit Exit-Code und stderr", async () => {
    const result = await stub("exit").validate(xml());
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Exit-Code 3");
    expect(result.message).toContain("libericapi.so");
  });

  it("reicht Fehler des Workers durch", async () => {
    expect(await stub("error").validate(xml())).toMatchObject({ ok: false, message: "kaputt" });
  });

  it("bricht hängende Prozesse nach dem Timeout ab", async () => {
    const started = Date.now();
    const result = await stub("hang", 500).validate(xml());
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Zeitüberschreitung");
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("verwirft eine schon eingetroffene Antwort nicht, wenn der Prozess danach hängt", async () => {
    const result = await stub("answer-hang", 500).validate(xml());
    expect(result).toMatchObject({ ok: true, transferTicket: "stub-ticket" });
  });

  it("startet den Worker über ERIC_WORKER_COMMAND, mit worker.ts als letztem Argument", async () => {
    const workerPath = join(fixtures, "worker-answer.mjs");
    const client = new EricProcessClient({
      ericHome: "/opt/eric",
      workerPath,
      workerCommand: ["/bin/sh", join(fixtures, "worker-command.sh"), process.execPath],
    });
    const result = await client.send(xml(), new Uint8Array([1, 2, 3]), "1234", { test: true });
    expect(result).toMatchObject({ ok: true, transferTicket: "stub-ticket" });
    expect(JSON.parse(result.responseXml)).toMatchObject({ workerCommand: workerPath, certMode: 0o600, pinOk: true });
    expect(Buffer.from(result.pdf!).toString()).toBe("%PDF-stub");
  });

  it("startet den Worker ohne ERIC_WORKER_COMMAND mit der eigenen Laufzeit", async () => {
    expect(JSON.parse((await stub("answer").validate(xml())).responseXml)).toMatchObject({ workerCommand: null });
  });

  it("meldet einen Worker-Befehl, den es nicht gibt, als Fehler mit dem Befehl", async () => {
    const client = new EricProcessClient({ ericHome: "/opt/eric", workerPath: join(fixtures, "worker-answer.mjs"), workerCommand: ["/gibt/es/nicht"] });
    const result = await client.validate(xml());
    expect(result.ok).toBe(false);
    // dash (CI, Dev-Container) endet mit 127, das bash 3.2 von macOS mit 126 („cannot execute“); beide nennen den Pfad
    expect(result.message).toMatch(/^ERiC-Prozess abgestürzt \(Exit-Code 12[67]\): .*\/gibt\/es\/nicht/);
  });

  it("meldet einen fehlenden Worker", async () => {
    const result = await new EricProcessClient({ ericHome: "/x", workerPath: join(fixtures, "gibt-es-nicht.mjs") }).validate(xml());
    expect(result.ok).toBe(false);
  });

  it("verweigert Senden, wenn Testmerker und Option nicht passen", async () => {
    const client = stub("answer");
    expect((await client.send(xml(false), new Uint8Array([1]), "1234", { test: true })).ok).toBe(false);
    expect((await client.send(xml(true), new Uint8Array([1]), "1234", { test: false })).ok).toBe(false);
  });

  it("verlangt eine Datenart-Version im XML", async () => {
    expect((await stub("answer").validate("<Elster/>")).ok).toBe(false);
  });
});

const bestaetigung = () => buildPostfachBestaetigungXml(["b-1"], { datenlieferant: "Test", herstellerId: "74931", produktVersion: "0.1.0", test: true });

// Der echte Worker gegen eine nachgebaute libericapi.so (nur mit C-Compiler)

const mockHome = compileMockEric(45);
const mockHome43 = compileMockEric(43);
afterAll(() => {
  for (const home of [mockHome, mockHome43]) if (home) rmSync(home, { recursive: true, force: true });
});

describe.skipIf(!mockHome)("EricProcessClient mit Mock-ERiC 45 über koffi", () => {
  const client = () => new EricProcessClient({ ericHome: mockHome!, logDir: mockHome! });

  it("validiert nur mit ERIC_VALIDIERE und ohne Parameterstrukturen", async () => {
    const result = await client().validate(xml());
    expect(result.ok).toBe(true);
    expect(result.message).toBe("Text zu 0 äö");
    expect(result.responseXml).toContain("<V>UStVA_2026</V><F>2</F><D>0:-</D><C>0:0:-</C>");
    expect(result.responseXml).toContain("<TH>keins</TH>");
  });

  it("sendet mit Flags, Druck- und Verschlüsselungsparametern", async () => {
    const result = await client().send(xml(), new Uint8Array([1]), "geheim", { test: true });
    expect(result.ok).toBe(true);
    expect(result.responseXml).toMatch(/<F>38<\/F><D>4:[^<]*protokoll\.pdf<\/D><C>3:42:geheim<\/C>/);
    expect(result.transferTicket).toBe("tt-123");
    expect(Buffer.from(result.pdf!).toString()).toBe("%PDF-mock");
  });

  it("sendet Nachrichten ohne Druck", async () => {
    const nachricht = buildNachrichtXml({
      steuernummer13: "9198011310010",
      bundesland: "BY",
      absender: { name: "Testfirma", strasse: "Musterstraße 1", plz: "93047", ort: "Regensburg" },
      betreff: "Test",
      text: "Hallo",
      herstellerId: "74931",
      produktVersion: "0.1.0",
      test: true,
    });
    const result = await client().send(nachricht, new Uint8Array([1]), "geheim", { test: true, print: false });
    expect(result.ok).toBe(true);
    expect(result.responseXml).toMatch(/<V>SonstigeNachrichten_22<\/V><F>6<\/F><D>0:-<\/D><C>3:42:geheim<\/C>/);
    expect(result.responseXml).toContain("<TH>keins</TH>");
    expect(result.pdf).toBeUndefined();
  });

  it("fragt das Postfach ab und lädt die Anhänge über Otto, Fehler je Datei", async () => {
    const anfrage = buildPostfachAnfrageXml({ datenlieferant: "Test", herstellerId: "74931", produktVersion: "0.1.0", test: true });
    const result = await client().fetchPostfach(anfrage, new Uint8Array([1]), "geheim", { test: true, herstellerId: "74931" });
    expect(result.ok).toBe(true);
    expect(result.responseXml).toMatch(/<V>PostfachAnfrage_32<\/V><F>6<\/F><D>0:-<\/D><C>3:42:geheim<\/C>/);
    expect(result.responseXml).toContain("<TH>keins</TH>");
    expect(result.bereitstellungen).toEqual([
      expect.objectContaining({ id: "b-1", datenart: "DivaBescheidESt", veranlagungszeitraum: "2025", anhaenge: expect.any(Array) }),
    ]);
    const [ok, fehlt] = result.dateien;
    expect(ok!.referenzId).toBe("ref-1");
    expect(Buffer.from(ok!.inhalt!).toString("latin1")).toBe("%PDF\0ref-1|12|geheim|74931");
    expect(fehlt).toEqual({ referenzId: "fehlt", fehler: "Otto-Fehler 610: Objekt nicht gefunden" });
  });

  it("bestätigt die Abholung", async () => {
    const result = await client().send(bestaetigung(), new Uint8Array([1]), "geheim", { test: true, print: false });
    expect(result.responseXml).toContain("<V>PostfachBestaetigung_32</V>");
    expect(result.responseXml).toContain("<TH>keins</TH>");
  });

  it("überlebt einen Segfault in der Bibliothek", async () => {
    const result = await client().validate(xml().replace("<Kz83>", "<Kz83>CRASH"));
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Signal SIGSEGV");
  });
});

// ERiC 43 erwartet das Transferhandle laut ericapi.h bei der Datenabholung, sonst NULL
describe.skipIf(!mockHome43)("EricProcessClient mit Mock-ERiC 43 über koffi", () => {
  const client = () => new EricProcessClient({ ericHome: mockHome43!, logDir: mockHome43! });

  it("übergibt bei Anmeldungen kein Transferhandle", async () => {
    const result = await client().send(xml(), new Uint8Array([1]), "geheim", { test: true });
    expect(result.ok).toBe(true);
    expect(result.responseXml).toContain("<TH>(nil)</TH>");
  });

  it("übergibt beim Postfach ein Transferhandle", async () => {
    const postfach = await client().send(bestaetigung(), new Uint8Array([1]), "geheim", { test: true, print: false });
    expect(postfach.responseXml).toContain("<TH>handle</TH>");
  });
});
