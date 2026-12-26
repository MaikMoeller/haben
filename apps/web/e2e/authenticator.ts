import { createHmac } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { testClient } from "../src/server/test-db-client.ts";
import { USER } from "./daten.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { gehe, warteAufHydrierung } from "./warten.ts";

/** Gegenprobe nach RFC 6238 ohne den Generator der Auth-Bibliothek. */
function totp(secret: string) {
  const bits = [...secret.replace(/=+$/, "")].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", key).update(counter).digest();
  return ((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

async function passwordLogin(page: Page, password: string) {
  await gehe(page, "/login");
  await page.getByRole("button", { name: "Passwort verwenden" }).click();
  await page.getByLabel("E-Mail").fill(USER.email);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Mit Passwort anmelden" }).click();
  await expect(page.getByRole("heading", { name: "Anmeldung bestätigen" })).toBeVisible();
}

async function recoveryLogin(page: Page, code: string) {
  await page.getByRole("button", { name: "Wiederherstellungscode verwenden" }).click();
  await page.getByLabel("Wiederherstellungscode", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Anmeldung bestätigen" }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

async function passkeyLoginPruefen(page: Page) {
  await expect(page).not.toHaveURL(/\/login/);
  expect(await (await page.request.get("/api/auth/get-session")).json()).toMatchObject({
    user: { twoFactorEnabled: true },
    session: { twoFactorVerified: true },
  });
  const sql = testClient(databaseUrlFuer("passwort"));
  try {
    expect(await sql`select method from user_logins order by id desc limit 1`).toEqual([{ method: "passkey" }]);
  } finally {
    await sql.end();
  }
}

/** Im Passwort-Durchlauf nach dem Passwortwechsel: echter WebAuthn- und Authenticator-Ablauf über die Oberfläche. */
/** Passkey in der Karte Passkeys hinzufügen: mit dem Vorschlag im Dialog oder mit `name` (#2301) */
export async function passkeyHinzufuegen(page: Page, name?: string): Promise<void> {
  const passkeys = page.getByRole("region", { name: "Passkeys" });
  await passkeys.getByRole("button", { name: "Passkey hinzufügen" }).click();
  const dialog = page.getByRole("dialog", { name: "Passkey hinzufügen" });
  if (name !== undefined) await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Hinzufügen" }).click();
  await expect(passkeys.getByText("Passkey hinzugefügt.")).toBeVisible();
}

export async function authenticatorPruefen(page: Page, password: string) {
  // Eigener Testclient: Die vorangegangenen Passwortwechsel verbrauchen bereits die IP-Versuche.
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.26" });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await gehe(page, "/einstellungen?bereich=sicherheit");
  await passkeyHinzufuegen(page);
  const card = page.getByRole("region", { name: "Authenticator-App", exact: true });
  await card.getByRole("button", { name: "Authenticator einrichten" }).click();
  await card.getByLabel("Passwort", { exact: true }).fill(password);
  await card.getByRole("button", { name: "Einrichtung beginnen" }).click();
  await expect(card.getByRole("img", { name: /QR-Code/ })).toBeVisible();
  const secret = (await card.locator(".two-factor-secret code").textContent())!.trim();
  const codes = await card.locator(".two-factor-codes code").allTextContents();
  expect(codes).toHaveLength(10);
  const downloadPromise = page.waitForEvent("download");
  await card.getByRole("button", { name: "Codes herunterladen" }).click();
  expect((await downloadPromise).suggestedFilename()).toBe("haben-wiederherstellungscodes.txt");
  await card.getByLabel("Ich habe die Wiederherstellungscodes sicher aufbewahrt.").check();
  await card.getByLabel("Authenticator-Code", { exact: true }).fill(totp(secret));
  await card.getByRole("button", { name: "Authenticator aktivieren" }).click();
  await expect(page).toHaveURL(/\/login/);
  // Der virtuelle Authenticator bestätigt Autofill sonst ohne menschlichen Klick vor dem Passwort-Submit.
  await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled: false });
  await passwordLogin(page, password);
  await page.getByRole("button", { name: "Anmeldung bestätigen" }).click();
  await expect(page.getByLabel("Authenticator-Code", { exact: true })).toBeFocused();
  await page.getByLabel("Authenticator-Code", { exact: true }).fill("000000");
  await page.getByLabel("Authenticator-Code", { exact: true }).press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();
  expect(await (await page.request.get("/api/auth/get-session")).json()).toBeNull();
  await recoveryLogin(page, codes[0]!);
  await page.context().clearCookies();
  await gehe(page, "/login");
  await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled: true });
  await page.getByRole("button", { name: "Mit Passkey anmelden" }).click();
  await passkeyLoginPruefen(page);
  // Der Passkey schließt nur seine eigene Anmeldung ab; das Passwort braucht weiterhin den zweiten Schritt.
  await page.context().clearCookies();
  await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled: false });
  await passwordLogin(page, password);
  expect(await (await page.request.get("/api/auth/get-session")).json()).toBeNull();
  await recoveryLogin(page, codes[1]!);
  await gehe(page, "/einstellungen?bereich=sicherheit");
  await card.getByRole("button", { name: "Authenticator entfernen" }).click();
  await card.getByLabel("Passwort", { exact: true }).fill(password);
  await card.getByRole("button", { name: "Authenticator entfernen" }).click();
  await page.getByRole("dialog", { name: "Authenticator entfernen?" }).getByRole("button", { name: "Authenticator entfernen" }).click();
  await expect(page).toHaveURL(/\/login/);
  await warteAufHydrierung(page);
  await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled: true });
  await page.getByRole("button", { name: "Mit Passkey anmelden" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await cdp.send("WebAuthn.disable");
}
