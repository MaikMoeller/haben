import { expect, test } from "@playwright/test";
import { freierPort, starteEigenenServer, warteAufServer } from "./eigener-server.ts";

/*
 * Endet ein selbst gestarteter Server (beenden.spec.ts, langsame-anfrage.spec.ts), bevor er antwortet, sagt der Test
 * das sofort und mit dem Grund. Vorher meldete er nach 30 Sekunden nur „nicht erreichbar“ (#3429).
 */

test("ein Server, der sich beim Start beendet, scheitert sofort mit Exit-Code und Ausgabe (#3429)", async () => {
  const port = await freierPort();
  const server = starteEigenenServer(`sh -c 'echo "Die Startprüfung ist fehlgeschlagen" >&2; exit 3'`, {
    port,
    datenbank: "postgres://unbenutzt.invalid/haben_e2e",
  });
  const start = Date.now();
  const fehler = await warteAufServer(server, `http://localhost:${port}/login`).then(
    () => null,
    (error: unknown) => error as Error,
  );
  expect(fehler?.message).toContain("Exit-Code 3");
  expect(fehler?.message).toContain("Die Startprüfung ist fehlgeschlagen");
  expect(Date.now() - start).toBeLessThan(5_000);
});
