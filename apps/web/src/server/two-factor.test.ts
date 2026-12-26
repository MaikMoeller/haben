import { createHmac } from "node:crypto";
import type postgres from "postgres";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cookieOf } from "./sso-test-provider.ts";
import { ohneTrigger, setupTestDb, testDatabaseUrl } from "./test-db.ts";

/** Das Geheimnis, wie Better Auth es vor dem Verschlüsseln erzeugt; in der Adresse für die App steht es als Base32. */
function geheimnis(uri: string): Buffer {
  const secret = new URL(uri).searchParams.get("secret")!;
  const bits = [...secret.replace(/=+$/, "")].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  return Buffer.from(bits.match(/.{8}/g)!.map((byte) => Number.parseInt(byte, 2)));
}

/** Unabhängige Gegenprobe nach RFC 6238, SHA-1, 30 Sekunden; der Produktivcode prüft mit Better Auth. */
function code(uri: string, offset = 0): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const digest = createHmac("sha1", geheimnis(uri)).update(counter).digest();
  return ((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

describe.skipIf(!testDatabaseUrl)("Authenticator (Postgres)", () => {
  let database: postgres.Sql;
  let handleAuth: typeof import("./auth.ts").handleAuth;
  let email = "inhaber@example.de";
  const password = "mein-langes-testpasswort";
  let client = 1;
  const request = (path: string, body?: unknown, cookie?: string, origin = "http://localhost:3000") =>
    handleAuth(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          origin,
          "x-forwarded-for": `127.0.${Math.floor(client / 250)}.${client++ % 250}`,
          ...(body ? { "content-type": "application/json" } : {}),
          ...(cookie ? { cookie } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  const signIn = () => request("/sign-in/email", { email, password });
  const factor = (path: string, body: unknown, cookie?: string) => request(`/two-factor/${path}`, body, cookie);
  const session = async (cookie: string) => {
    const response = await request("/get-session", undefined, cookie);
    return response.ok ? response.json() : null;
  };

  beforeEach(async () => {
    email = "inhaber@example.de";
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    database = await setupTestDb();
    ({ handleAuth } = await import("./auth.ts"));
    // Better Auth überspringt Origins sonst unter NODE_ENV=test; hier wie im Produktivbetrieb prüfen.
    (await (await import("./auth.ts")).auth().$context).skipOriginCheck = false;
    const { setupCode } = await import("./setup-code.ts");
    const response = await handleAuth(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          "x-haben-setup-code": setupCode(),
          "x-forwarded-for": `127.1.0.${client++}`,
        },
        body: JSON.stringify({ name: "Testperson", email, password }),
      }),
    );
    expect(response.status).toBe(200);
  }, 60_000);

  afterEach(async () => {
    vi.useRealTimers();
    await database?.end();
    await (await import("./db/index.ts")).closeDatabase();
  });

  async function enroll() {
    const cookie = cookieOf((await signIn()).headers);
    const response = await factor("enable", { password, method: "totp" }, cookie);
    expect(response.status).toBe(200);
    const data = (await response.json()) as { totpURI: string; backupCodes: string[] };
    return { cookie, ...data };
  }

  async function active() {
    const data = await enroll();
    const response = await factor("verify-totp", { code: code(data.totpURI) }, data.cookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ signInAgain: true });
    return data;
  }

  it("aktiviert erst nach Passwort und App-Code, widerruft Sitzungen und protokolliert ohne Geheimnisse", async () => {
    const otherCookie = cookieOf((await signIn()).headers);
    expect((await factor("enable", { password: "falsch" }, otherCookie)).ok).toBe(false);
    const data = await enroll();
    expect(data.backupCodes).toHaveLength(10);
    expect(await database`select two_factor_enabled from "user"`).toEqual([{ two_factor_enabled: false }]);
    expect((await factor("verify-totp", { code: "falsch" }, data.cookie)).ok).toBe(false);
    expect(await session(otherCookie)).not.toBeNull();
    const existingSession = await session(otherCookie);
    const before = await database`select * from session where id = ${existingSession.session.id}`;
    const enabled = await factor("verify-totp", { code: code(data.totpURI) }, data.cookie);
    expect(enabled.status).toBe(200);
    expect(enabled.headers.getSetCookie()).toEqual([]);
    expect(await database`select id from session`).toHaveLength(0);
    expect(await session(otherCookie)).toBeNull();
    expect(await database`select two_factor_enabled from "user"`).toEqual([{ two_factor_enabled: true }]);
    const [stored] = await database`select * from two_factor`;
    expect(stored!.ciphertext).not.toContain(geheimnis(data.totpURI).toString("utf8"));
    expect(stored!.backup_codes_ciphertext).not.toContain(data.backupCodes[0]);
    const audit = await database`select old_value, new_value, actor from audit_log where table_name = 'two_factor'`;
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toContain("ciphertext");
    expect(JSON.stringify(audit)).not.toContain(data.backupCodes[0]);
    expect(audit.every((row) => row.actor === stored!.user_id)).toBe(true);
    // Eine konkurrierende Anmeldung könnte nach dem Widerruf noch eine alte Sitzung schreiben.
    const row = before[0]!;
    for (const path of ["disable", "generate-backup-codes", "enable"]) {
      await database`insert into session (id, token, user_id, expires_at) values (${row.id}, ${row.token}, ${row.user_id}, ${row.expires_at})`;
      expect((await factor(path, { password }, otherCookie)).status).toBe(401);
      expect(await database`select two_factor_enabled from "user"`).toEqual([{ two_factor_enabled: true }]);
    }
    expect(await session(otherCookie)).toBeNull();
    await expect(database`truncate two_factor`).rejects.toThrow();
  });

  it("gibt vor dem zweiten Schritt keinen Zugang, verwirft abgelaufene Codes und verhindert Wiederholungen", async () => {
    const data = await active();
    const [before] = await database`select count(*)::int as n from user_logins`;
    const pending = await signIn();
    expect(await pending.json()).toMatchObject({ twoFactorRedirect: true });
    const cookie = cookieOf(pending.headers);
    expect(await session(cookie)).toBeNull();
    expect(await database`select count(*)::int as n from user_logins`).toEqual([before]);
    expect((await factor("verify-totp", { code: code(data.totpURI, -5) }, cookie)).ok).toBe(false);
    expect((await factor("verify-totp", { code: code(data.totpURI) }, cookie)).status).toBe(401);
    const verified = await factor("verify-totp", { code: code(data.totpURI, 1) }, cookie);
    expect(verified.status).toBe(200);
    const signedIn = await session(cookieOf(verified.headers));
    expect(signedIn?.session.twoFactorVerified).toBe(true);
    expect(await database`select method from user_logins order by id desc limit 1`).toEqual([{ method: "authenticator" }]);
    const second = cookieOf((await signIn()).headers);
    // Auch der zuvor verbrauchte Code bleibt nach einer anderen erfolgreichen Einlösung gesperrt.
    expect((await factor("verify-totp", { code: code(data.totpURI) }, second)).status).toBe(401);
    expect((await factor("verify-totp", { code: code(data.totpURI, 1) }, second)).status).toBe(401);
    expect((await factor("verify-backup-code", { code: data.backupCodes[0], trustDevice: true }, second)).status).toBe(403);
    expect((await factor("verify-backup-code", { code: data.backupCodes[0], disableSession: true }, second)).status).toBe(403);
    expect((await factor("enable", { password, method: "otp" }, cookieOf(verified.headers))).status).toBe(403);
  });

  it("verbraucht einen Wiederherstellungscode auch parallel nur einmal und kann die übrigen ersetzen", async () => {
    const data = await active();
    const a = cookieOf((await signIn()).headers);
    const b = cookieOf((await signIn()).headers);
    const results = await Promise.all([a, b].map((cookie) => factor("verify-backup-code", { code: data.backupCodes[0] }, cookie)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await database`select method from user_logins order by id desc limit 1`).toEqual([{ method: "wiederherstellungscode" }]);
    const cookie = cookieOf(results.find((r) => r.ok)!.headers);
    expect((await session(cookie))?.session.twoFactorVerified).toBe(true);
    const renewed = await factor("generate-backup-codes", { password }, cookie);
    expect(renewed.status).toBe(200);
    const codes = (await renewed.json()).backupCodes;
    const pending = cookieOf((await signIn()).headers);
    expect((await factor("verify-backup-code", { code: data.backupCodes[1] }, pending)).status).toBe(401);
    expect((await factor("verify-backup-code", { code: codes[0] }, pending)).status).toBe(200);
    expect((await factor("disable", { password: "falsch" }, cookie)).ok).toBe(false);
    expect((await factor("disable", { password }, cookie)).status).toBe(200);
    expect(await database`select id from session`).toHaveLength(0);
    expect(await database`select id from two_factor`).toHaveLength(0);
    expect(await (await signIn()).json()).not.toHaveProperty("twoFactorRedirect");
  });

  it("verrät bei abgeschalteter Passwort-Anmeldung (#2280) keinen zweiten Schritt", async () => {
    await active();
    await database`update "user" set password_login_disabled_at = now()`;
    const response = await signIn();
    expect(response.status).toBe(401);
    expect(await response.json()).not.toHaveProperty("twoFactorRedirect");
  });

  it("behält Fehlversuche über neue Herausforderungen hinweg und sperrt nach zehn falschen Codes", async () => {
    const data = await active();
    for (let round = 0; round < 2; round++) {
      const cookie = cookieOf((await signIn()).headers);
      for (let attempt = 0; attempt < 5; attempt++) expect((await factor("verify-totp", { code: "falsch" }, cookie)).ok).toBe(false);
    }
    const [stored] = await database`select failed_verification_count, locked_until from two_factor`;
    expect(stored!.failed_verification_count).toBe(10);
    expect(new Date(stored!.locked_until).getTime()).toBeGreaterThan(Date.now());
    const cookie = cookieOf((await signIn()).headers);
    expect((await factor("verify-backup-code", { code: data.backupCodes[0] }, cookie)).status).toBe(429);
  });

  it("weist abgelaufene Herausforderungen, fremde Origins und gesperrte Konten ab", async () => {
    const data = await active();
    const pending = cookieOf((await signIn()).headers);
    expect((await request("/two-factor/verify-backup-code", { code: data.backupCodes[0] }, pending, "https://fremd.example")).status).toBe(403);
    await database`update verification set expires_at = now() - interval '1 minute' where identifier like '2fa-%'`;
    expect((await factor("verify-backup-code", { code: data.backupCodes[0] }, pending)).ok).toBe(false);
    const next = cookieOf((await signIn()).headers);
    await ohneTrigger(database, (tx) => tx`update "user" set locked_at = now()`);
    expect((await factor("verify-backup-code", { code: data.backupCodes[0] }, next)).status).toBe(401);
    expect(await database`select id from session`).toHaveLength(0);
  });

  it("rollt bei Audit-Fehlern die Aktivierung samt Sitzungswiderruf zurück", async () => {
    const data = await enroll();
    await database`create function test_factor_audit() returns trigger language plpgsql as $$ begin
      if new.table_name = 'user' and new.new_value->>'two_factor_enabled' = 'true' then raise exception 'Testfehler'; end if;
      return new; end $$`;
    await database`create trigger test_factor_audit before insert on audit_log for each row execute function test_factor_audit()`;
    expect((await factor("verify-totp", { code: code(data.totpURI) }, data.cookie)).status).toBe(503);
    expect(await database`select two_factor_enabled from "user"`).toEqual([{ two_factor_enabled: false }]);
    expect(await session(data.cookie)).not.toBeNull();
    expect(await database`select verified from two_factor`).toEqual([{ verified: false }]);
  });

  it("nimmt denselben App-Code bei zwei parallelen Anmeldungen nur einmal an", async () => {
    const data = await active();
    const cookies = await Promise.all([signIn(), signIn()].map(async (response) => cookieOf((await response).headers)));
    const responses = await Promise.all(cookies.map((cookie) => factor("verify-totp", { code: code(data.totpURI, 1) }, cookie)));
    expect(responses.map((response) => response.status).sort()).toEqual([200, 401]);
    expect(await database`select two_factor_verified from session`).toEqual([{ two_factor_verified: true }]);
  });

  it("verbraucht bei fehlgeschlagenem Anmelde-Audit weder Herausforderung noch Wiederherstellungscode", async () => {
    const data = await active();
    const cookie = cookieOf((await signIn()).headers);
    await database`create function test_login_audit() returns trigger language plpgsql as $$ begin
      if new.table_name = 'user_logins' then raise exception 'Testfehler'; end if; return new; end $$`;
    await database`create trigger test_login_audit before insert on audit_log for each row execute function test_login_audit()`;
    expect((await factor("verify-backup-code", { code: data.backupCodes[0] }, cookie)).status).toBe(503);
    expect(await database`select id from session`).toHaveLength(0);
    await database`drop trigger test_login_audit on audit_log`;
    const response = await factor("verify-backup-code", { code: data.backupCodes[0] }, cookie);
    expect(response.status).toBe(200);
    expect((await session(cookieOf(response.headers)))?.session.twoFactorVerified).toBe(true);
  });

  it("schützt auch den Steuerberatungszugang und lässt den Faktor nicht über Kontodaten abschalten", async () => {
    const [owner] = await database`select id from "user"`;
    const { createInvitation } = await import("./modules/zugang/index.ts");
    const { INVITATION_HEADER } = await import("./anmeldung.ts");
    const invitation = await createInvitation(owner!.id, { label: "Testkanzlei" });
    email = "kanzlei@example.de";
    const registered = await handleAuth(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          [INVITATION_HEADER]: invitation.token,
          "x-forwarded-for": `127.2.0.${client++}`,
        },
        body: JSON.stringify({ name: "Testkanzlei", email, password }),
      }),
    );
    expect(registered.status).toBe(200);
    const data = await active();
    const pending = cookieOf((await signIn()).headers);
    const response = await factor("verify-backup-code", { code: data.backupCodes[0] }, pending);
    const cookie = cookieOf(response.headers);
    expect((await session(cookie))?.user.role).toBe("steuerberatung");
    expect((await request("/update-user", { twoFactorEnabled: false }, cookie)).status).toBe(404);
    expect(await database`select two_factor_enabled from "user" where email = ${email}`).toEqual([{ two_factor_enabled: true }]);
    expect((await factor("generate-backup-codes", { password }, cookie)).status).toBe(200);
  });
});
