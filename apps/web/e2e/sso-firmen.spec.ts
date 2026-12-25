import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { BASE, eigeneAdresse, ISSUER, PORTAL, providerLogin, startSso, ZWEITE } from "./sso-helfer.ts";
import { warteAufHydrierung } from "./warten.ts";

/*
 * „Firma wechseln“ mit SSO (#3918) im SSO-Durchlauf (playwright.sso-only.config.ts): Studio Nord (Port 3218) und Werkstatt Süd
 * (Port 3222, nur im Produktionslauf) haben dieselbe Liste mit Gruppen in HABEN_FIRMEN, dazu Atelier West, das es nicht gibt.
 * Studio Nord hat außerdem das Firmenportal. Dass ohne passende Firma nur „Zum Firmenportal“ dasteht, prüft
 * sso-firmenportal.spec.ts, den Entzug einer Gruppe src/server/sso-firmen.test.ts gegen Postgres.
 */

const nav = (page: Page) => page.getByRole("navigation", { name: "Hauptnavigation" });
const knopf = (page: Page) => nav(page).getByRole("button", { name: "Firma wechseln" });
const liste = (page: Page) => nav(page).getByRole("group", { name: "Firma wechseln" });

/** Text aller Antworten von `BASE` außer Skripten, Stilen und Bildern: HTML mit den Daten der Seite und Serverfunktionen */
function antworten(page: Page): () => Promise<string> {
  const texte: Promise<string>[] = [];
  page.on("response", (antwort) => {
    const typ = antwort.headers()["content-type"] ?? "";
    if (antwort.url().startsWith(BASE) && !/javascript|css|image|font/.test(typ)) texte.push(antwort.text().catch(() => ""));
  });
  return async () => (await Promise.all(texte)).join("\n");
}

async function anmelden(page: Page, email: string, gruppen: string, ziel: string) {
  await eigeneAdresse(page);
  await page.goto(`${BASE}/login?anmelden=sso`, { timeout: 120_000 });
  await providerLogin(page, email, gruppen);
  await page.waitForURL(`${BASE}${ziel}`);
  await warteAufHydrierung(page);
}

/** Werkstatt Süd einrichten, in einem eigenen Kontext: Im Test hat der Browser dort noch keine Sitzung */
async function zweiteEinrichten(browser: Browser) {
  const kontext = await browser.newContext();
  const page = await kontext.newPage();
  await page.goto(`${ZWEITE}/setup`);
  await warteAufHydrierung(page);
  await startSso(page, "Mit Test-SSO einrichten");
  await providerLogin(page, "inhaberin@example.de", "haben-sued-inhaber");
  await page.waitForURL(`${ZWEITE}/`);
  await kontext.close();
}

async function ohneVerstoesse(page: Page) {
  for (const modus of ["hell", "dunkel"]) {
    await page.evaluate((m) => localStorage.setItem("haben-modus", m), modus);
    await page.reload();
    await warteAufHydrierung(page);
    if (page.viewportSize()!.width <= 860) await nav(page).getByRole("button", { name: "Menü" }).click();
    await knopf(page).click();
    await expect(liste(page)).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations, modus).toEqual([]);
    // Wie in sso-only.spec.ts: Bilder der offenen Liste für einen Pull Request
    const ordner = process.env.SSO_ONLY_SCREENSHOT_DIR;
    if (ordner) await page.screenshot({ path: `${ordner}/firma-wechseln-${modus}-${page.viewportSize()!.width}.png`, animations: "disabled" });
  }
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ request }) => {
  await request.post(`${ISSUER}/__test/reset`);
});

test("zeigt nur die Firmen aus den eigenen Gruppen, die übrigen stehen auch nicht in der Antwort des Servers", async ({ page }) => {
  const text = antworten(page);
  await anmelden(page, "inhaberin@example.de", "familie, haben-inhaber, haben-sued-inhaber", "/");
  await knopf(page).click();
  const links = liste(page).getByRole("link");
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toHaveAccessibleName("Werkstatt Süd");
  await expect(links.nth(0)).toHaveAttribute("href", `${ZWEITE}/login?anmelden=sso`);
  await expect(links.nth(0).locator(".firma-kachel")).toHaveCSS("background-color", "rgb(180, 83, 9)");
  // Mit Firmenportal steht der Weg dorthin zuletzt
  await expect(links.nth(1)).toHaveAccessibleName("Zum Firmenportal");
  await expect(links.nth(1)).toHaveAttribute("href", `${PORTAL}/?von=haben`);

  const gesendet = await text();
  // Die Gegenprobe: Der Text enthält die Liste, sonst bewiese das Fehlen der übrigen Firma nichts
  expect(gesendet).toContain("Werkstatt Süd");
  expect(gesendet).not.toMatch(/Atelier West|west\.example\.de|haben-(west|sued)-inhaber/);

  await ohneVerstoesse(page);
  // Eingeklappt dieselbe Liste im Flyout, am Handy im Menü
  await page.keyboard.press("Escape");
  await nav(page).getByRole("button", { name: "Seitenleiste einklappen" }).click();
  await knopf(page).click();
  await expect(liste(page).getByRole("link").last()).toHaveAccessibleName("Zum Firmenportal");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 375, height: 812 });
  await ohneVerstoesse(page);
  await expect(liste(page).getByRole("link").last()).toHaveAccessibleName("Zum Firmenportal");
  for (const link of await liste(page).getByRole("link").all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test("mit Sitzung beim Anmeldedienst führt ein Klick ohne weitere Eingabe in die andere Firma und zurück", async ({ page, request, browser }) => {
  test.skip(!process.env.E2E_SERVER_COMMAND, "die zweite Instanz läuft nur mit dem gebauten Server (E2E_SERVER_COMMAND)");
  await zweiteEinrichten(browser);
  await anmelden(page, "inhaberin@example.de", "haben-inhaber, haben-sued-inhaber", "/");
  // Ab hier meldet der Testanbieter die Person mit ihrer Sitzung an, ohne sein Formular zu zeigen
  await request.post(`${ISSUER}/__test/control`, { data: { auto: true } });

  await eigeneAdresse(page);
  await knopf(page).click();
  await liste(page).getByRole("link", { name: "Werkstatt Süd" }).click();
  await page.waitForURL(`${ZWEITE}/`);
  await warteAufHydrierung(page);
  await knopf(page).click();
  // Werkstatt Süd hat kein Firmenportal, und sich selbst nennt sie nicht
  await expect(liste(page).getByRole("link")).toHaveCount(1);
  await liste(page).getByRole("link", { name: "Studio Nord" }).click();
  await page.waitForURL(`${BASE}/`);
  await expect(knopf(page)).toBeVisible();
  expect(page.context().pages()).toHaveLength(1);
});

test("die Steuerberatung sieht keinen Umschalter, auch nicht als Inhaber einer anderen Firma", async ({ page }) => {
  const text = antworten(page);
  await anmelden(page, "kanzlei-wechsel@example.de", "haben-steuerberatung, haben-sued-inhaber", "/steuerberatung");
  await expect(nav(page).getByRole("link", { name: "Haben", exact: true })).toBeVisible();
  await expect(nav(page).getByText(/Firma wechseln|Zum Firmenportal/)).toHaveCount(0);
  const gesendet = await text();
  expect(gesendet).toContain("kanzlei-wechsel@example.de");
  expect(gesendet).not.toMatch(/Werkstatt Süd|Atelier West|west\.example\.de|haben-(west|sued)-inhaber/);
});
