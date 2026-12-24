import { once } from "node:events";
import { createServer, type Server } from "node:net";
import { createInterface } from "node:readline";
import type postgres from "postgres";
import { afterAll, beforeAll, expect, describe, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Belegpostfach der Instanz ohne STARTTLS am Server (Postgres, #2758)", () => {
  let sql: postgres.Sql;
  let server: Server;
  const lines: string[] = [];
  beforeAll(async () => {
    sql = await setupTestDb();
    server = createServer((socket) => {
      socket.on("error", () => {});
      socket.write("* OK bereit\r\n");
      createInterface({ input: socket }).on("line", (line) => {
        lines.push(line);
        const [tag, command] = line.split(" ");
        if (command === "CAPABILITY") socket.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK fertig\r\n`);
        else socket.write(`${tag} OK fertig\r\n`);
      });
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("kein Port");
    for (const [key, value] of Object.entries({
      HABEN_MAIL_IMAP_HOST: "127.0.0.1",
      HABEN_MAIL_IMAP_PORT: String(address.port),
      HABEN_MAIL_IMAP_SECURE: "false",
      HABEN_MAIL_IMAP_USER: "belege@firma.example",
      HABEN_MAIL_IMAP_PASSWORD: "geheim-2758",
    }))
      vi.stubEnv(key, value);
  }, 30_000);
  afterAll(async () => {
    server?.close();
    vi.unstubAllEnvs();
    await sql?.end();
  });

  it("nennt den Grund im Server-Log und meldet sich nicht im Klartext an", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { fetchInbox } = await import("./inbox.ts");
    await expect(fetchInbox("max")).rejects.toThrow("Details stehen im Server-Log.");
    const calls = log.mock.calls;
    log.mockRestore();
    expect(calls).toEqual([[expect.stringMatching(/^Belegpostfach der Instanz: Der Server bietet kein STARTTLS an\./)]]);
    expect(lines.join("\n")).not.toContain("LOGIN");
  });
});
