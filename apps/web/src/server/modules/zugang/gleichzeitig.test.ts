import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PASSWORT_LINK_PFAD, PASSWORT_LINK_UNGUELTIG } from "../../../lib/passwort.ts";
import { testClient } from "../../test-db-client.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Einen Inhaber sperren, während ein anderer Aufruf dieselben Zeilen braucht (#3937): Einlösen seiner Einladung oder
 * seines Passwortlinks, Speichern der Firmendaten. Beide Aufrufe enden ohne Verklemmung. Die Reihenfolge stellt der Test
 * her, indem er das Audit-Log hält, bis beide warten.
 */
describe.skipIf(!testDatabaseUrl)("Sperren eines Inhabers und gleichzeitige Aufrufe (Postgres)", { timeout: 60_000 }, () => {
  let sql: postgres.Sql;
  let halter: postgres.Sql;
  let auth: typeof import("../../auth.ts").auth;
  let handleAuth: typeof import("../../auth.ts").handleAuth;
  let zugang: typeof import("./index.ts");
  let kalender: typeof import("../finanzamt/index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let claimInvitation: typeof import("../../anmeldung.ts").claimInvitation;
  let setupCode: string;
  let erika: string;
  let max: string;
  let kanzlei: string;

  async function signUp(name: string, headers: Record<string, string>) {
    const body = { name, email: `${name.toLowerCase()}@example.de`, password: "ein-sehr-langes-passwort" };
    return (await auth().api.signUpEmail({ body, headers: new Headers(headers) })).user.id;
  }
  const einladen = async (name: string, role: "inhaber" | "steuerberatung") =>
    signUp(name, { "x-haben-einladung": (await zugang.createInvitation(erika, { label: name, role })).token });

  const wartende = (n: number) =>
    expect
      .poll(async () => (await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)[0]!.n, {
        timeout: 20_000,
      })
      .toBe(n);
  /** Erika sperrt Max, `aufruf` kommt dazu, solange das Sperren auf das Audit-Log wartet; das Ergebnis beider */
  async function beimSperren<T>(aufruf: () => Promise<T>) {
    let beide!: Promise<[PromiseSettledResult<void>, PromiseSettledResult<T>]>;
    await halter.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('haben.audit_chain'))`;
      const sperren = zugang.lockAccount(erika, max);
      const gesperrt = Promise.allSettled([sperren]);
      await wartende(1);
      const dazu = Promise.allSettled([aufruf()]);
      await wartende(2);
      beide = Promise.all([gesperrt, dazu]).then(([[a], [b]]) => [a, b]);
    });
    return beide;
  }

  beforeAll(async () => {
    sql = await setupTestDb();
    halter = testClient(testDatabaseUrl!);
    ({ auth, handleAuth } = await import("../../auth.ts"));
    zugang = await import("./index.ts");
    kalender = await import("../finanzamt/index.ts");
    mcp = await import("../mcp/index.ts");
    ({ claimInvitation } = await import("../../anmeldung.ts"));
    setupCode = (await import("../../setup-code.ts")).setupCode();
  }, 60_000);
  afterAll(async () => {
    await halter?.end();
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate "user", invitations, password_reset_links, mcp_tokens, token_events, company cascade`;
    erika = await signUp("Erika", { "x-haben-setup-code": setupCode });
    max = await einladen("Max", "inhaber");
    kanzlei = await einladen("Kanzlei", "steuerberatung");
    // Mit Token und Abo schreibt das Sperren in mehrere Tabellen
    await mcp.setMcpEnabled(erika, true);
    await mcp.createMcpToken({ name: "Auswertung", days: 30 }, new Date(), max);
    await kalender.createCalendarToken(max);
  });

  it("seine Einladung einlösen: Sie gilt nicht mehr", async () => {
    const { token } = await zugang.createInvitation(max, { label: "Petra", role: "inhaber" });
    expect(await beimSperren(() => claimInvitation(token, "petra@example.de"))).toEqual([
      { status: "fulfilled", value: undefined },
      { status: "fulfilled", value: null },
    ]);
  });

  it("seinen Passwortlink einlösen: Der Link ist ungültig, keine Störung", async () => {
    const { token } = await zugang.createPasswordLink(max, kanzlei);
    const einloesen = async () => {
      const response = await handleAuth(
        new Request(`http://localhost:3000${PASSWORT_LINK_PFAD}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token, password: "ein-ganz-neues-passwort" }),
        }),
      );
      return [response.status, await response.json()];
    };
    expect(await beimSperren(einloesen)).toEqual([
      { status: "fulfilled", value: undefined },
      { status: "fulfilled", value: [400, { message: PASSWORT_LINK_UNGUELTIG }] },
    ]);
  });

  it("Firmendaten speichern: Beides gelingt", async () => {
    expect((await beimSperren(() => mcp.setMcpEnabled(erika, true))).map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
  });
});
