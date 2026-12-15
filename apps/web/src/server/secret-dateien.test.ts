import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { secretsAusDateien } from "./secret-dateien.ts";

describe("Secrets aus Dateien (<NAME>_FILE)", () => {
  let ordner: string;
  const datei = (name: string, inhalt: string) => {
    const pfad = join(ordner, name);
    writeFileSync(pfad, inhalt);
    return pfad;
  };
  beforeEach(() => {
    ordner = mkdtempSync(join(tmpdir(), "haben-secrets-"));
  });
  afterEach(() => rmSync(ordner, { recursive: true, force: true }));

  it("liest den Wert aus der Datei, ohne den Zeilenumbruch am Ende", () => {
    const umgebung: NodeJS.ProcessEnv = { BETTER_AUTH_SECRET_FILE: datei("auth", `${"a".repeat(32)}\n`) };
    secretsAusDateien({ umgebung });
    expect(umgebung.BETTER_AUTH_SECRET).toBe("a".repeat(32));
  });

  it("behält Zeilenumbrüche mitten im Wert und entfernt nur einen am Ende (auch CRLF)", () => {
    const umgebung: NodeJS.ProcessEnv = { EXTRACTION_API_KEY_FILE: datei("key", "zeile1\nzeile2\r\n") };
    secretsAusDateien({ umgebung });
    expect(umgebung.EXTRACTION_API_KEY).toBe("zeile1\nzeile2");
  });

  it("lässt Variablen ohne _FILE und leere _FILE unverändert", () => {
    const umgebung: NodeJS.ProcessEnv = { DATABASE_URL: "postgres://db/haben", HABEN_ENCRYPTION_KEY_FILE: "" };
    secretsAusDateien({ umgebung });
    expect(umgebung).toEqual({ DATABASE_URL: "postgres://db/haben", HABEN_ENCRYPTION_KEY_FILE: "" });
  });

  it("nimmt die Datei, wenn die Variable selbst leer gesetzt ist (Compose ohne Wert in .env)", () => {
    const umgebung: NodeJS.ProcessEnv = { DATABASE_URL: "", DATABASE_URL_FILE: datei("url", "postgres://db/haben") };
    secretsAusDateien({ umgebung });
    expect(umgebung.DATABASE_URL).toBe("postgres://db/haben");
  });

  it("bricht ab, wenn Variable und Datei mit verschiedenen Werten gesetzt sind", () => {
    const umgebung: NodeJS.ProcessEnv = { HABEN_ENCRYPTION_KEY: "x", HABEN_ENCRYPTION_KEY_FILE: datei("k", "y") };
    expect(() => secretsAusDateien({ umgebung })).toThrow("HABEN_ENCRYPTION_KEY und HABEN_ENCRYPTION_KEY_FILE sind beide gesetzt");
  });

  it("lässt sich mehrfach aufrufen, etwa aus einer zweiten Kopie von env.ts", () => {
    const umgebung: NodeJS.ProcessEnv = { DATABASE_URL_FILE: datei("url", "postgres://db/haben\n") };
    secretsAusDateien({ umgebung });
    expect(() => secretsAusDateien({ umgebung })).not.toThrow();
    expect(umgebung.DATABASE_URL).toBe("postgres://db/haben");
  });

  it("nennt bei einer fehlenden Datei Variable und Pfad", () => {
    const pfad = join(ordner, "fehlt");
    expect(() => secretsAusDateien({ umgebung: { BETTER_AUTH_SECRET_FILE: pfad } })).toThrow(
      `BETTER_AUTH_SECRET_FILE: ${pfad} lässt sich nicht lesen (ENOENT)`,
    );
  });

  it("bricht bei einer leeren Datei ab", () => {
    expect(() => secretsAusDateien({ umgebung: { ANTHROPIC_API_KEY_FILE: datei("leer", "\n") } })).toThrow("ANTHROPIC_API_KEY_FILE");
  });

  it("verrät weder Variable noch Datei in der Fehlermeldung", () => {
    const umgebung: NodeJS.ProcessEnv = { OIDC_CLIENT_SECRET: "geheim-variable", OIDC_CLIENT_SECRET_FILE: datei("s", "geheim-datei") };
    expect(() => secretsAusDateien({ umgebung })).toThrow(expect.objectContaining({ message: expect.not.stringMatching(/geheim-variable|geheim-datei/) }));
  });

  it("nimmt dieselbe Angabe in Variable und Datei hin", () => {
    const umgebung: NodeJS.ProcessEnv = { HABEN_METRICS_TOKEN: "t".repeat(32), HABEN_METRICS_TOKEN_FILE: datei("m", "t".repeat(32)) };
    expect(() => secretsAusDateien({ umgebung })).not.toThrow();
  });

  it("liest keine Datei für Variablen außerhalb der Liste", () => {
    const lesen = vi.fn(() => "x");
    secretsAusDateien({ umgebung: { LEXOFFICE_API_URL_FILE: "/etc/passwd", ENABLE_BANKING_KEY_FILE: "/run/secrets/enablebanking.pem" }, lesen });
    expect(lesen).not.toHaveBeenCalled();
  });
});

describe("env() mit Secrets aus Dateien", () => {
  let ordner: string;
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    ordner = mkdtempSync(join(tmpdir(), "haben-secrets-env-"));
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    vi.stubEnv("HABEN_ENCRYPTION_KEY", "");
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(ordner, { recursive: true, force: true });
  });

  it("startet nur mit Dateien für Datenbank und Schlüssel", async () => {
    const schreiben = (name: string, inhalt: string) => {
      writeFileSync(join(ordner, name), `${inhalt}\n`);
      return join(ordner, name);
    };
    const schluessel = Buffer.alloc(32, 7).toString("base64");
    vi.stubEnv("DATABASE_URL_FILE", schreiben("db", "postgres://haben:pw@db:5432/haben"));
    vi.stubEnv("BETTER_AUTH_SECRET_FILE", schreiben("auth", "s".repeat(40)));
    vi.stubEnv("HABEN_ENCRYPTION_KEY_FILE", schreiben("enc", schluessel));
    const e = (await import("./env.ts")).env();
    expect(e.DATABASE_URL).toBe("postgres://haben:pw@db:5432/haben");
    expect(e.BETTER_AUTH_SECRET).toBe("s".repeat(40));
    expect(e.HABEN_ENCRYPTION_KEY).toBe(schluessel);
  });

  it("liest die Eigentümerverbindung nie aus einer Datei: sie bliebe für den Server lesbar", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://haben:pw@db:5432/haben");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(40));
    vi.stubEnv("HABEN_ENCRYPTION_KEY", Buffer.alloc(32).toString("base64"));
    vi.stubEnv("MIGRATION_DATABASE_URL", "");
    writeFileSync(join(ordner, "owner"), "postgres://owner:geheim@db:5432/haben");
    vi.stubEnv("MIGRATION_DATABASE_URL_FILE", join(ordner, "owner"));
    (await import("./env.ts")).env();
    expect(process.env.MIGRATION_DATABASE_URL).toBe("");
  });

  it("nennt bei fehlendem Schlüssel Variable, .env-Name und _FILE", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://haben:pw@db:5432/haben");
    vi.stubEnv("HABEN_ENCRYPTION_KEY", Buffer.alloc(32).toString("base64"));
    await expect((async () => (await import("./env.ts")).env())()).rejects.toThrow("fehlt: AUTH_SECRET in .env oder BETTER_AUTH_SECRET_FILE");
  });

  it("verträgt eine zweite Kopie von env.ts im selben Prozess (Nitro-Plugin und SSR-Bundle)", async () => {
    const schreiben = (name: string, inhalt: string) => {
      writeFileSync(join(ordner, name), `${inhalt}\n`);
      return join(ordner, name);
    };
    vi.stubEnv("DATABASE_URL_FILE", schreiben("db", "postgres://haben:pw@db:5432/haben"));
    vi.stubEnv("BETTER_AUTH_SECRET_FILE", schreiben("auth", "s".repeat(40)));
    vi.stubEnv("HABEN_ENCRYPTION_KEY_FILE", schreiben("enc", Buffer.alloc(32, 7).toString("base64")));
    (await import("./env.ts")).env();
    vi.resetModules();
    expect((await import("./env.ts")).env().DATABASE_URL).toBe("postgres://haben:pw@db:5432/haben");
  });

  it("meldet beim zweiten Aufruf nach einem Fehler wieder den eigentlichen Fehler", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://haben:pw@db:5432/haben");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(40));
    writeFileSync(join(ordner, "enc"), "zu-kurz\n");
    vi.stubEnv("HABEN_ENCRYPTION_KEY_FILE", join(ordner, "enc"));
    const { env } = await import("./env.ts");
    expect(env).toThrow("32 Byte");
    expect(env).toThrow("32 Byte");
  });

  it("liest OIDC_CLIENT_SECRET_FILE im Standardmodus nicht, wie die übrigen OIDC-Werte", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://haben:pw@db:5432/haben");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(40));
    vi.stubEnv("HABEN_ENCRYPTION_KEY", Buffer.alloc(32).toString("base64"));
    vi.stubEnv("OIDC_ONLY", "false");
    vi.stubEnv("OIDC_CLIENT_SECRET_FILE", join(ordner, "fehlt"));
    expect((await import("./env.ts")).env().OIDC_CLIENT_SECRET).toBeUndefined();
  });
});

describe("CLI-Skripte mit Secrets aus Dateien", () => {
  let ordner: string;
  beforeEach(() => {
    ordner = mkdtempSync(join(tmpdir(), "haben-secrets-cli-"));
  });
  afterEach(() => rmSync(ordner, { recursive: true, force: true }));

  it("migrate.ts ignoriert OIDC_CLIENT_SECRET_FILE im Standardmodus", () => {
    const ergebnis = spawnSync(process.execPath, [fileURLToPath(new URL("./db/migrate.ts", import.meta.url))], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", OIDC_ONLY: "false", OIDC_CLIENT_SECRET_FILE: join(ordner, "fehlt") },
    });
    expect(ergebnis.status).not.toBe(0);
    expect(ergebnis.stderr).toContain("DATABASE_URL");
    expect(ergebnis.stderr).not.toContain("OIDC_CLIENT_SECRET_FILE");
  });

  it("sso-uebernahme.ts ignoriert fremde fehlende Secret-Dateien", () => {
    const ergebnis = spawnSync(process.execPath, [fileURLToPath(new URL("./db/sso-uebernahme.ts", import.meta.url))], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", BETTER_AUTH_SECRET_FILE: join(ordner, "fehlt") },
    });
    expect(ergebnis.status).toBe(2);
    expect(ergebnis.stderr).toContain("Aufruf: sso-uebernahme.ts");
    expect(ergebnis.stderr).not.toContain("ENOENT");
  });
});
