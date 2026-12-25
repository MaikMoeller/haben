import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";
import { APP_RUNNING_LOCK } from "./app-lock.ts";
import { prepareLocalOwner } from "./local-owner.ts";

describe.skipIf(!testDatabaseUrl)("Offline-Rückweg aus SSO (Postgres)", () => {
  let database: postgres.Sql;
  const password = "ein-neues-lokales-passwort";
  beforeAll(async () => {
    vi.stubEnv("OIDC_ONLY", "false");
    database = await setupTestDb();
    // Vorab laden: Unter Last dauert der erste Import länger als die 5 Sekunden eines Tests
    await import("../auth.ts");
  }, 60_000);
  beforeEach(async () => {
    await leeren(database)`truncate "user", invitations cascade`;
    await database`insert into "user"(id,name,email,role) values('sso','SSO','sso@example.de',null),('other','Andere','other@example.de',null)`;
    await database`insert into account(id,account_id,provider_id,user_id) values('identity','["https://offline.invalid","subject"]','oidc','sso')`;
  });
  afterAll(async () => {
    await database?.end();
    await (await import("./index.ts")).closeDatabase();
    vi.unstubAllEnvs();
  });
  it("prüft ohne Änderungen und ohne erreichbaren IdP", async () => {
    expect(await prepareLocalOwner(database, { userId: "sso", apply: false })).toEqual({ applied: false, passwordRequired: true, others: [] });
    expect((await database`select role from "user" where id='sso'`)[0]!.role).toBeNull();
    expect(await database`select id from account where provider_id='credential'`).toHaveLength(0);
  });
  it("erhält Identität und Konto, setzt einen Hash und ermöglicht echte lokale Anmeldung", async () => {
    await prepareLocalOwner(database, { userId: "sso", apply: true, password });
    const { auth } = await import("../auth.ts");
    const result = await auth().api.signInEmail({ body: { email: "sso@example.de", password }, headers: new Headers({ origin: "http://localhost:3000" }) });
    expect(result.user.id).toBe("sso");
    expect(await database`select id from account where provider_id='oidc'`).toHaveLength(1);
    const [credential] = await database`select password from account where provider_id='credential'`;
    expect(credential!.password).not.toBe(password);
    expect(await database`select user_id from local_owner_recoveries where user_id='sso'`).not.toHaveLength(0);
    expect(JSON.stringify(await database`select new_value from audit_log where table_name='local_owner_recoveries'`)).not.toContain(password);
  });
  it("verweigert Arbeit bei laufender Anwendung", async () => {
    const lockClient = postgres(testDatabaseUrl!, { max: 1 });
    const connection = await lockClient.reserve();
    try {
      await connection`select pg_advisory_lock_shared(${APP_RUNNING_LOCK})`;
      await expect(prepareLocalOwner(database, { userId: "sso", apply: true, password })).rejects.toThrow(/stoppen/);
    } finally {
      await connection`select pg_advisory_unlock_shared(${APP_RUNNING_LOCK})`;
      connection.release();
      await lockClient.end();
    }
  });
  it("ersetzt keinen anderen lokalen Inhaber", async () => {
    await database`insert into "user"(id,name,email,role) values('local','Lokal','local@example.de','inhaber')`;
    await expect(prepareLocalOwner(database, { userId: "sso", apply: true, password })).rejects.toThrow(/anderen lokalen Inhaber/);
  });
  it("stellt einen von mehreren Inhabern wieder her, auch gesperrt; der andere bleibt (#3937)", async () => {
    await database`insert into "user"(id,name,email,role) values('erste','Erste','erste@example.de','inhaber')`;
    await database`insert into invitations(token_hash,role,label,created_by,expires_at,accepted_at,accepted_email)
      values('zweite','inhaber','Zweite','erste',now() + interval '1 day',now(),'zweite@example.de')`;
    await database`insert into "user"(id,name,email,role) values('zweite','Zweite','zweite@example.de','inhaber')`;
    await database`update "user" set locked_at=now() where id='zweite'`;
    await prepareLocalOwner(database, { userId: "zweite", apply: true, password });
    expect(await database`select id, role, locked_at from "user" where role='inhaber' order by id`).toEqual([
      { id: "erste", role: "inhaber", locked_at: null },
      { id: "zweite", role: "inhaber", locked_at: null },
    ]);
    // Ein reines SSO-Konto wird daneben auch jetzt keiner, weder per Skript noch am Skript vorbei
    await expect(prepareLocalOwner(database, { userId: "sso", apply: true, password })).rejects.toThrow(/anderen lokalen Inhaber/);
    await expect(
      database.begin(async (tx) => {
        await tx`select set_config('haben.actor', 'system:local-owner-recovery', true)`;
        await tx`select haben_prepare_local_owner('sso')`;
      }),
    ).rejects.toThrow(/nicht ersetzen/);
  });
  it("nennt die anderen aktiven Inhaber und sperrt sie auf Wunsch, auch wem der Anbieter die Rolle entzogen hat (#3937)", async () => {
    await database`insert into "user"(id,name,email,role) values('erste','Erste','erste@example.de','inhaber')`;
    await database`insert into invitations(token_hash,role,label,created_by,expires_at,accepted_at,accepted_email)
      values('zweite','inhaber','Zweite','erste',now() + interval '1 day',now(),'zweite@example.de')`;
    await database`insert into "user"(id,name,email,role) values('zweite','Zweite','zweite@example.de','inhaber')`;
    const { hashPassword } = await import("better-auth/crypto");
    await database`insert into account(id,account_id,provider_id,user_id,password) values('zugang','zweite','credential','zweite',${await hashPassword("das-alte-lokale-passwort")})`;
    // Die Anmeldung über den Anbieter wurde abgewiesen, das lokale Passwort gibt es noch (sso-callback.ts)
    await database`insert into sso_roles(user_id,issuer,role) values('zweite','https://offline.invalid',null)`;
    const others = [{ id: "zweite", name: "Zweite", entzogen: true }];
    expect(await prepareLocalOwner(database, { userId: "erste", apply: false, lockOthers: true })).toMatchObject({ applied: false, others });
    const gesperrt = async () => (await database`select id from "user" where locked_at is not null`).map((r) => r.id);
    expect(await prepareLocalOwner(database, { userId: "erste", apply: true, password })).toMatchObject({ applied: true, others });
    expect(await gesperrt()).toEqual([]);

    await prepareLocalOwner(database, { userId: "erste", apply: true, lockOthers: true });
    expect(await gesperrt()).toEqual(["zweite"]);
    const { auth } = await import("../auth.ts");
    const anmelden = (email: string, mit: string) =>
      auth().api.signInEmail({ body: { email, password: mit }, headers: new Headers({ origin: "http://localhost:3000" }) });
    await expect(anmelden("zweite@example.de", "das-alte-lokale-passwort")).rejects.toThrow();
    expect((await anmelden("erste@example.de", password)).user.id).toBe("erste");
  });
  it("verlangt Passwort für reine SSO-Konten und lässt gewöhnliche Rollenänderungen gesperrt", async () => {
    await expect(prepareLocalOwner(database, { userId: "sso", apply: true })).rejects.toThrow(/Passwort/);
    await expect(database`update "user" set role='inhaber' where id='sso'`).rejects.toThrow(/Rolle/);
    await expect(prepareLocalOwner(database, { userId: "sso", apply: true, password: "kurz" })).rejects.toThrow(/12 Zeichen/);
  });
  it("macht aus einem Steuerberatungskonto keinen Inhaber, weder per Skript noch am Trigger vorbei", async () => {
    await database`insert into "user"(id,name,email,role) values('kanzlei','Kanzlei','kanzlei@example.de','steuerberatung')`;
    await expect(prepareLocalOwner(database, { userId: "kanzlei", apply: true, password })).rejects.toThrow(/Steuerberatung/);
    await expect(
      database.begin(async (tx) => {
        await tx`select set_config('haben.actor', 'system:local-owner-recovery', true)`;
        await tx`select haben_prepare_local_owner('kanzlei')`;
      }),
    ).rejects.toThrow(/Rolle/);
    expect((await database`select role from "user" where id='kanzlei'`)[0]!.role).toBe("steuerberatung");
  });
  it("setzt ein übergebenes Passwort auch bei vorhandenem Zugang neu", async () => {
    await prepareLocalOwner(database, { userId: "sso", apply: true, password: "das-alte-vergessene-passwort" });
    await database`update "user" set locked_at=null where id='sso'`;
    await prepareLocalOwner(database, { userId: "sso", apply: true, password });
    expect(await database`select id from account where provider_id='credential'`).toHaveLength(1);
    const { auth } = await import("../auth.ts");
    const result = await auth().api.signInEmail({ body: { email: "sso@example.de", password }, headers: new Headers({ origin: "http://localhost:3000" }) });
    expect(result.user.id).toBe("sso");
  });
  it("lässt mit einem übergebenen Passwort die Anmeldung mit Passwort wieder zu (#2280)", async () => {
    await prepareLocalOwner(database, { userId: "sso", apply: true, password: "das-alte-vergessene-passwort" });
    await database`update "user" set locked_at=null, password_login_disabled_at=now() where id='sso'`;
    await prepareLocalOwner(database, { userId: "sso", apply: true });
    expect((await database`select password_login_disabled_at from "user" where id='sso'`)[0]!.password_login_disabled_at).not.toBeNull();
    await prepareLocalOwner(database, { userId: "sso", apply: true, password });
    expect((await database`select password_login_disabled_at from "user" where id='sso'`)[0]!.password_login_disabled_at).toBeNull();
    const { auth } = await import("../auth.ts");
    const result = await auth().api.signInEmail({ body: { email: "sso@example.de", password }, headers: new Headers({ origin: "http://localhost:3000" }) });
    expect(result.user.id).toBe("sso");
  });
  it("setzt mit einem übergebenen Passwort auch eine aktive Authenticator-App zurück (#2260)", async () => {
    await prepareLocalOwner(database, { userId: "sso", apply: true, password: "das-alte-vergessene-passwort" });
    await database`update "user" set locked_at=null, two_factor_enabled=true where id='sso'`;
    await database`insert into two_factor(id,user_id,ciphertext,backup_codes_ciphertext,verified) values('tf-1','sso','enc-secret','enc-codes',true)`;
    await prepareLocalOwner(database, { userId: "sso", apply: true });
    expect((await database`select two_factor_enabled from "user" where id='sso'`)[0]!.two_factor_enabled).toBe(true);
    expect(await database`select id from two_factor where user_id='sso'`).toHaveLength(1);
    await prepareLocalOwner(database, { userId: "sso", apply: true, password });
    expect((await database`select two_factor_enabled from "user" where id='sso'`)[0]!.two_factor_enabled).toBe(false);
    expect(await database`select id from two_factor where user_id='sso'`).toHaveLength(0);
    const { auth } = await import("../auth.ts");
    const result = await auth().api.signInEmail({ body: { email: "sso@example.de", password }, headers: new Headers({ origin: "http://localhost:3000" }) });
    expect(result.user.id).toBe("sso");
  });
  it("rollt Rolle, Credential und Nachweis bei einem Datenbankfehler zurück", async () => {
    await database`create function test_recovery_failure() returns trigger language plpgsql as $$ begin raise exception 'test rollback'; end; $$`;
    await database`create trigger test_recovery_failure before insert on account for each row execute function test_recovery_failure()`;
    try {
      await expect(prepareLocalOwner(database, { userId: "sso", apply: true, password })).rejects.toThrow(/test rollback/);
    } finally {
      await database`drop trigger test_recovery_failure on account`;
      await database`drop function test_recovery_failure()`;
    }
    expect((await database`select role from "user" where id='sso'`)[0]!.role).toBeNull();
    expect(await database`select id from account where provider_id='credential'`).toHaveLength(0);
  });
});
