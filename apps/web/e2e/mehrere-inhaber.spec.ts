import { expect, type Page, test } from "@playwright/test";
import { ANONYMOUS, USER } from "./daten.ts";
import { axeVerstoesse, bestaetigen } from "./einrichtung.ts";
import { gehe } from "./warten.ts";

/*
 * Mehrere Inhaber ohne Single Sign-on (#3937), mit den Daten aus dem Grundbestand: Der erste lädt einen zweiten ein, der
 * dieselben Rechte hat, sperrt ihn, gibt ihn frei und entfernt ihn. Umgekehrt ginge es genauso, beendete hier aber die
 * Sitzung, mit der die übrigen Tests arbeiten; das prüft mehrere-inhaber.test.ts. Zugänge von Inhabern ändert nur, wer
 * sich gerade angemeldet hat; die gespeicherte Sitzung der übrigen Tests ist dafür zu alt.
 */

test.use(ANONYMOUS);

const ZWEITE = { name: "Erika Muster", email: "erika.muster@example.com", password: "erika-passwort-e2e" };

async function anmelden(page: Page, { email, password }: { email: string; password: string }) {
  await gehe(page, "/login");
  await page.getByRole("button", { name: "Passwort verwenden" }).click();
  await page.getByLabel("E-Mail").fill(email);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Mit Passwort anmelden" }).click();
}
const angemeldet = (page: Page) => page.waitForURL((adresse) => !adresse.pathname.startsWith("/login"));

test("zweiter Inhaber: einladen, alle Rechte, sperren, freigeben, entfernen", async ({ page: owner, browser }) => {
  test.setTimeout(180_000);
  await anmelden(owner, USER);
  await angemeldet(owner);
  await gehe(owner, "/einstellungen?bereich=sicherheit");
  await owner.getByRole("combobox", { name: "Rolle" }).click();
  await owner.getByRole("option", { name: "Inhaber" }).click();
  await expect(owner.getByRole("combobox", { name: "Rolle" })).toHaveAccessibleDescription(/Ein Inhaber hat dieselben Rechte wie du/);
  await owner.getByLabel("Bezeichnung").fill(ZWEITE.name);
  await owner.getByRole("button", { name: "Einladungslink erzeugen" }).click();
  // Die Rolle steht am Link, damit niemand versehentlich einen Zugang mit allen Rechten verschickt
  const link = owner.getByRole("textbox", { name: /Einladungslink für „Erika Muster“ · Inhaber/ });
  await expect(link).toHaveValue(/\/einladung\//);
  const url = await link.inputValue();

  const context = await browser.newContext(ANONYMOUS);
  const page = await context.newPage();
  await gehe(page, url);
  await expect(page.getByRole("heading", { name: "Zugang als Inhaber" })).toBeVisible();
  await expect(page.getByText("Mit diesem Zugang hast du alle Rechte")).toBeVisible();
  expect(await axeVerstoesse(page), "Einladung").toEqual([]);
  await page.getByLabel("Name").fill(ZWEITE.name);
  await page.getByLabel("E-Mail").fill(ZWEITE.email);
  await page.getByLabel("Passwort").fill(ZWEITE.password);
  await page.getByRole("button", { name: "Zugang anlegen" }).click();
  await page.getByRole("link", { name: "Später" }).click();
  await page.waitForURL((adresse) => adresse.pathname === "/");

  // Alle Rechte: die Buchhaltung und die Zugänge, dort der andere mit Menü und der eigene ohne
  const nav = page.getByRole("navigation", { name: "Hauptnavigation" });
  for (const name of ["Belege", "Bank", "Einstellungen"]) await expect(nav.getByRole("link", { name, exact: true }).first(), name).toBeVisible();
  expect((await page.request.get(`/api/export/${new Date().getFullYear()}`)).status()).toBe(200);
  await gehe(page, "/einstellungen?bereich=sicherheit");
  await expect(page.getByRole("button", { name: "Aktionen für Max Mustermann" })).toBeVisible();
  await expect(page.getByRole("button", { name: `Aktionen für ${ZWEITE.name}` })).toHaveCount(0);

  // Sperren beendet die Sitzung, auch die Rückfrage ist zugänglich
  await gehe(owner, "/einstellungen?bereich=sicherheit");
  const aktion = async (name: string) => {
    await owner.getByRole("button", { name: `Aktionen für ${ZWEITE.name}` }).click();
    await owner.getByRole("menuitem", { name }).click();
  };
  await expect(owner.getByRole("button", { name: "Aktionen für Max Mustermann" })).toHaveCount(0);
  await aktion("Sperren");
  await expect(owner.getByRole("dialog", { name: `Zugang ${ZWEITE.name} sperren?` })).toBeVisible();
  expect(await axeVerstoesse(owner), "Rückfrage zum Sperren").toEqual([]);
  await bestaetigen(owner, "Sperren");
  const zeile = owner.locator(".history-row").filter({ has: owner.getByRole("button", { name: `Aktionen für ${ZWEITE.name}` }) });
  await expect(zeile.getByText("gesperrt")).toBeVisible();
  await gehe(page, "/belege");
  await expect(page).toHaveURL(/\/login/);

  // Freigegeben meldet er sich wieder an, entfernt nicht mehr
  await aktion("Freigeben");
  await expect(zeile.getByText("gesperrt")).toHaveCount(0);
  await anmelden(page, ZWEITE);
  await angemeldet(page);
  await aktion("Entfernen");
  await bestaetigen(owner, "Entfernen");
  await expect(zeile).toHaveCount(0);
  await anmelden(page, ZWEITE);
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  await context.close();
});
