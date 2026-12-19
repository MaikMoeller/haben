import { expect, test } from "@playwright/test";
import { KEEP_ALIVE_TIMEOUT_MS } from "./keep-alive.ts";

/*
 * Playwrights APIRequestContext (`page.request`) hält eine Keep-Alive-Verbindung in seinem Agent und verwirft eine
 * inzwischen vom Server geschlossene nicht: Nach mehr als 5 s Leerlauf brach die nächste Anfrage mit `read ECONNRESET`
 * ab. Der E2E-Server antwortet deshalb mit einer längeren Frist (e2e/keep-alive-preload.ts); der Test wartet über die
 * Standardgrenze von 5 s hinaus und fragt danach über dieselbe Verbindung erneut.
 */

test.setTimeout(30_000);

test("eine Keep-Alive-Verbindung trägt nach mehr als fünf Sekunden Leerlauf weiter", async ({ page }) => {
  const erste = await page.request.get("/api/auth/get-session");
  expect(erste.status()).toBe(200);
  await erste.text();

  await new Promise((weiter) => setTimeout(weiter, 6_500));

  const zweite = await page.request.get("/api/auth/get-session");
  expect(zweite.status()).toBe(200);
  await zweite.text();
  expect(zweite.headers()["keep-alive"]).toContain(`timeout=${KEEP_ALIVE_TIMEOUT_MS / 1000}`);
});
