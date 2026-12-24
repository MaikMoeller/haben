import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Fehler des Systemversands im Server-Log (Postgres, #2758)", () => {
  let sql: postgres.Sql;
  beforeAll(async () => {
    sql = await setupTestDb();
    vi.stubEnv("HABEN_SYSTEM_SMTP_URL", "smtps://system:geheim-950@smtp.betreiber.example:465");
    vi.stubEnv("HABEN_SYSTEM_MAIL_FROM", "system@betreiber.example");
    await sql`insert into "user"(id, name, email, role) values ('inhaber', 'Max', 'max@firma.example', 'inhaber')`;
  }, 30_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
  });

  it("nennt dem Betreiber die Kennung, nicht die Antwort des Servers", async () => {
    const mail = await import("./mail.ts");
    mail.setMailTransportForTests(() => ({
      sendMail: async () => {
        throw Object.assign(new Error("Invalid login: 535 geheim-950"), {
          code: "EAUTH",
          responseCode: 535,
          response: "535 geheim-950",
          command: "AUTH PLAIN",
        });
      },
    }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await mail.sendTestMail("inhaber")).ok).toBe(false);
    const calls = log.mock.calls;
    log.mockRestore();
    expect(calls).toEqual([["Systemversand: EAUTH, 535, AUTH PLAIN"]]);
  });
});
