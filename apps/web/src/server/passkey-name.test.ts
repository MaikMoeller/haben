import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PASSKEY_NAME_MAX } from "../lib/passkey-name.ts";
import { cookieOf } from "./sso-test-provider.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "./test-db.ts";

/*
 * Name eines Passkeys (#2301): Der Hook in auth.ts prüft ihn beim Umbenennen und beim Speichern eines neuen, fremde Passkeys
 * lehnt Better Auth selbst ab. Im Schlüsselbund des Systems steht die E-Mail des Zugangs, nicht der Name für Haben.
 */
describe.skipIf(!testDatabaseUrl)("Name eines Passkeys (Postgres)", () => {
  let database: postgres.Sql;
  let handleAuth: typeof import("./auth.ts").handleAuth;
  const email = "inhaber@example.de";
  const password = "ein-langes-testpasswort";
  let ownerId: string;
  let cookie: string;
  let client = 1;
  const zuLang = "x".repeat(PASSKEY_NAME_MAX + 1);

  const request = (path: string, body?: unknown, headers?: Record<string, string>) =>
    handleAuth(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          origin: "http://localhost:3000",
          "x-forwarded-for": `127.0.2.${client++ % 250}`,
          cookie,
          ...(body ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  const addPasskey = async (userId: string) => {
    const id = `${userId}-pk-${Math.random().toString(36).slice(2)}`;
    await database`insert into passkey(id, name, public_key, user_id, credential_id, counter, device_type, backed_up)
      values (${id}, 'Haben', 'schluessel', ${userId}, ${id}, 0, 'singleDevice', false)`;
    return id;
  };
  const nameOf = async (id: string) => (await database`select name from passkey where id = ${id}`)[0]!.name as string;
  const rename = (id: string, name: unknown) => request("/passkey/update-passkey", { id, name });
  const registerOptions = (name?: string) => request(`/passkey/generate-register-options${name === undefined ? "" : `?name=${encodeURIComponent(name)}`}`);
  const expectNameRejected = async (response: Response) => {
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "PASSKEY_NAME" });
  };

  beforeAll(async () => {
    database = await setupTestDb();
    ({ handleAuth } = await import("./auth.ts"));
  }, 60_000);

  beforeEach(async () => {
    await leeren(database)`truncate "user", audit_log, audit_chain cascade`;
    const { setupCode } = await import("./setup-code.ts");
    cookie = "";
    const signedUp = await request("/sign-up/email", { name: "Inhaber", email, password }, { "x-haben-setup-code": setupCode() });
    expect(signedUp.ok).toBe(true);
    ownerId = (await signedUp.json()).user.id;
    const signedIn = await request("/sign-in/email", { email, password });
    expect(signedIn.status).toBe(200);
    cookie = cookieOf(signedIn.headers);
  });

  afterAll(async () => {
    await database?.end();
    await (await import("./db/index.ts")).closeDatabase();
  });

  it("benennt den eigenen Passkey um, getrimmt", async () => {
    const id = await addPasskey(ownerId);
    const response = await rename(id, "  YubiKey am Schlüsselbund  ");
    expect(response.status).toBe(200);
    expect(await nameOf(id)).toBe("YubiKey am Schlüsselbund");
    expect((await rename(id, "y".repeat(PASSKEY_NAME_MAX))).status).toBe(200);
  });

  it("lehnt einen leeren oder zu langen Namen ab und lässt den alten stehen", async () => {
    const id = await addPasskey(ownerId);
    expect((await rename(id, "   ")).status).toBe(400);
    // Nur unsichtbare Zeichen und ein NUL-Byte: 400 statt einer leeren Zeile bzw. 503 aus Postgres
    expect((await rename(id, "\u200b")).status).toBe(400);
    expect((await rename(id, "Lap\u0000top")).status).toBe(400);
    await expectNameRejected(await rename(id, zuLang));
    expect(await nameOf(id)).toBe("Haben");
  });

  it("lehnt den Passkey eines anderen Kontos ab", async () => {
    await database`insert into "user"(id, name, email, role) values ('stb', 'Kanzlei', 'kanzlei@example.de', 'steuerberatung')`;
    const fremd = await addPasskey("stb");
    expect((await rename(fremd, "Übernommen")).status).toBe(401);
    expect(await nameOf(fremd)).toBe("Haben");
  });

  it("die Optionen zum Hinzufügen nennen dem Authenticator die E-Mail, was auch immer in der Query steht", async () => {
    for (const name of ["Safari auf iPhone", zuLang, " ", undefined]) {
      const response = await registerOptions(name);
      expect(response.status).toBe(200);
      expect((await response.json()).user).toMatchObject({ name: email, displayName: email });
    }
  });

  it("ohne Sitzung gibt es keine Optionen zum Hinzufügen", async () => {
    cookie = "";
    expect((await registerOptions("Safari auf iPhone")).status).toBe(401);
  });

  it("prüft den Namen beim Speichern eines neuen Passkeys, bevor Better Auth die Antwort des Authenticators ansieht", async () => {
    for (const name of [zuLang, "", undefined]) await expectNameRejected(await request("/passkey/verify-registration", { response: {}, name }));
  });

  describe("Hinzufügen nur kurz nach der Anmeldung", () => {
    const verify = (extra = {}) => request("/passkey/verify-registration", { name: "Laptop", response: {}, ...extra });
    const anmeldungVor = (minuten: number) => database`update session set created_at = now() - make_interval(mins => ${minuten})`;

    it("vier Minuten danach geht es, nach sechs lehnen beide Schritte ab", async () => {
      await anmeldungVor(4);
      expect((await registerOptions()).status).toBe(200);
      await anmeldungVor(6);
      for (const response of [await registerOptions(), await verify()]) {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "SESSION_NOT_FRESH", message: expect.stringContaining("fünf Minuten") });
      }
      expect(await database`select 1 from passkey`).toHaveLength(0);
    });

    it("eröffnet keine Sitzung, und andere Passkeys lassen sich weiter umbenennen", async () => {
      expect((await verify({ createSession: true })).status).toBe(403);
      const id = await addPasskey(ownerId);
      await anmeldungVor(60);
      expect((await rename(id, "Handy")).status).toBe(200);
    });
  });
});
