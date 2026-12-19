import type http from "node:http";
import { describe, expect, it } from "vitest";
import { KEEP_ALIVE_TIMEOUT_MS, mitLangerKeepAlive } from "../../e2e/keep-alive.ts";

// Den Preload des E2E-Servers (apps/web/e2e/keep-alive-preload.ts) prüft apps/web/e2e/keep-alive.spec.ts am echten Server
describe("mitLangerKeepAlive", () => {
  it("setzt die Keep-Alive-Frist am Server und lässt ihn selbst stehen", () => {
    const server = { keepAliveTimeout: 5_000 } as http.Server;
    expect(mitLangerKeepAlive(server)).toBe(server);
    expect(server.keepAliveTimeout).toBe(KEEP_ALIVE_TIMEOUT_MS);
  });

  it("lässt die Frist länger als die Testzeit von 120 s", () => {
    expect(KEEP_ALIVE_TIMEOUT_MS).toBeGreaterThan(120_000);
  });
});
