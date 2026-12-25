import { expect, type Page } from "@playwright/test";

export const BASE = `${process.env.E2E_SERVER_COMMAND ? "https" : "http"}://localhost:3218`;
export const ISSUER = `${process.env.E2E_SERVER_COMMAND ? "https" : "http"}://127.0.0.1:3216`;

export const PORTAL = `${process.env.E2E_SERVER_COMMAND ? "https" : "http"}://localhost:3217`;

/**
 * Zweite Haben-Instanz (#3918), nur im Produktionslauf gestartet. Unter 127.0.0.1 statt localhost: Cookies gelten je Host,
 * nicht je Port, sonst teilten sich beide Instanzen die Sitzung
 */
export const ZWEITE = `${process.env.E2E_SERVER_COMMAND ? "https" : "http"}://127.0.0.1:3222`;

/**
 * Startet die SSO-Anmeldung. Better Auth lässt je Adresse nur 3 Anmeldeversuche in 10 Sekunden zu und liest die Adresse
 * aus X-Forwarded-For (hinter Caddy, src/server/auth.ts); jeder Start kommt deshalb von einer eigenen Adresse
 * (198.51.100.0/24, TEST-NET-2), statt dass der Test wartet.
 */
let starts = 0;
const workerOctet = 1 + (process.pid % 250);

export async function eigeneAdresse(page: Page) {
  starts += 1;
  const ip = `198.18.${workerOctet}.${((starts - 1) % 250) + 1}`;
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": ip });
}

export async function startSso(page: Page, button: string) {
  await eigeneAdresse(page);
  await page.getByRole("button", { name: button }).click();
}

export async function expectClosed(page: Page) {
  await expect.poll(() => page.isClosed()).toBe(true);
}

export async function providerLogin(page: Page, email: string, groups: string) {
  await expect(page.getByRole("heading", { name: "Testanbieter" })).toBeVisible();
  await page.getByLabel("E-Mail").fill(email);
  await page.getByLabel("Gruppen").fill(groups);
  await page.getByRole("button", { name: "Anmelden", exact: true }).click();
}
