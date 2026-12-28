import { expect, test } from "@playwright/test";
import { SESSION } from "./daten.ts";
import { axeVerstoesse } from "./einrichtung.ts";
import { HANDY } from "./kopfzeile.ts";
import { planSperre } from "./plan-sperre.ts";
import { gehe } from "./warten.ts";

/*
 * Szenario „Kunde zahlt später“ der Liquiditätsvorschau (#2539) mit den Daten aus dem Grundbestand: wählen, Tage ändern, Link öffnen,
 * wieder abwählen; Fokus und Ausschnitt bleiben nach der Eingabe, die Ansage steht bereit.
 */

test.use({ storageState: SESSION });
planSperre(test, "geteilt");

test("Liquidität: Szenario „Kunde zahlt später“ steht in der Adresse und neben den Zahlen ohne Szenario", async ({ page }) => {
  await gehe(page, "/auswertungen/liquiditaet?horizont=6m");
  await expect(page.getByLabel("Tage später")).toHaveCount(0);
  const ende = page.locator(".liq-kennzahlen .card").filter({ hasText: "Am Ende" }).locator(".kpi-value");
  const ohne = await ende.textContent();

  const kunde = page.getByRole("combobox", { name: "Szenario: Kunde zahlt später" });
  await kunde.fill("Alle");
  await page.getByRole("option", { name: "Alle Kunden" }).click();
  await expect(page).toHaveURL(/horizont=6m&szenario=alle&tage=30$/);
  await expect(page.getByText("Szenario: Alle Kunden, Zahlung 30 Tage später.")).toBeVisible();
  await expect(page.locator(".liq-im-szenario")).toHaveCount(2);
  await expect(ende).toHaveText(ohne!);
  // Kurve und Tabelle zeigen wirklich das Szenario, nicht zweimal die Zahlen ohne
  const vergleich = page.locator(".liq-kurve .line-vergleich");
  await expect(vergleich).toHaveCount(1);
  await expect(vergleich).not.toHaveAttribute("d", (await page.locator(".liq-kurve .line-series").getAttribute("d"))!);
  await expect(page.getByRole("heading", { name: "Verlauf im Szenario" })).toBeVisible();
  await expect(
    page
      .locator(".liq-table")
      .getByText(/^ohne Szenario /)
      .first(),
  ).toBeVisible();
  await page.locator(".liq-kurve svg[role=img]").hover();
  await expect(page.locator(".chart-tooltip .tt-row")).toHaveCount(2);
  await expect(page.locator(".chart-tooltip")).toContainText(/€\s*Ohne Szenario.*€\s*Im Szenario/);

  // Eine ungültige Zahl rechnet nichts neu, eine gültige übernimmt Enter
  const tage = page.getByLabel("Tage später");
  await tage.fill("400");
  await tage.press("Enter");
  await expect(page.getByText("Ganze Zahl von 1 bis 365")).toBeVisible();
  await expect(page).toHaveURL(/tage=30$/);
  await tage.fill("60");
  await tage.press("Enter");
  await expect(page).toHaveURL(/szenario=alle&tage=60$/);
  await expect(page.getByText("Zahlung 60 Tage später.")).toBeVisible();

  // Der Link allein genügt, und die Übersicht kennt das Szenario nicht
  await gehe(page, "/auswertungen/liquiditaet?horizont=6m&szenario=alle&tage=60");
  await expect(kunde).toHaveValue("Alle Kunden");
  await kunde.fill("Ohne");
  await page.getByRole("option", { name: "Ohne Szenario" }).click();
  await expect(page).toHaveURL(/horizont=6m$/);
  await expect(page.locator(".liq-im-szenario")).toHaveCount(0);
});

for (const [name, groesse] of [
  ["Desktop", { width: 1280, height: 700 }],
  ["Handy", HANDY],
] as const) {
  test(`Liquidität: nach Enter in „Tage später“ bleiben Fokus und Ausschnitt (${name})`, async ({ page }) => {
    await page.setViewportSize(groesse);
    await gehe(page, "/auswertungen/liquiditaet?szenario=alle&tage=30");
    const tage = page.getByLabel("Tage später");
    await tage.evaluate((feld) => window.scrollTo(0, feld.getBoundingClientRect().top + scrollY - 200));
    // Erst nach der Eingabe messen: Der Browser rückt das Feld beim Fokussieren selbst unter dem stehenden Kopf hervor
    await tage.fill("60");
    const vorher = await page.evaluate(() => scrollY);
    expect(vorher).toBeGreaterThan(100);
    await tage.press("Enter");
    await expect(page.getByText("Zahlung 60 Tage später.")).toBeVisible();
    await expect(tage).toBeFocused();
    await expect(tage).toHaveValue("60");
    expect(Math.abs((await page.evaluate(() => scrollY)) - vorher)).toBeLessThan(80);
    // Zurück im Browser: Das Feld zeigt wieder die Tage aus der Adresse
    await page.goBack();
    await expect(page.getByText("Zahlung 30 Tage später.")).toBeVisible();
    await expect(tage).toHaveValue("30");
  });
}

test("Liquidität: der Bereich für die Ansage des Szenarios steht schon vor der Wahl", async ({ page }) => {
  await gehe(page, "/auswertungen/liquiditaet");
  const ansage = page.locator(".liq-kurve > [aria-live=polite]");
  await expect(ansage).toHaveCount(1);
  await expect(ansage).toBeEmpty();
  // Bei neuen Tagen den ganzen Satz ansagen, nicht nur die Zahl
  await expect(ansage).toHaveAttribute("aria-atomic", "true");
});

for (const modus of ["hell", "dunkel"]) {
  test(`Liquidität mit Szenario ohne Verstöße gegen die Barrierefreiheit (${modus})`, async ({ page }) => {
    await page.addInitScript((m) => localStorage.setItem("haben-modus", m), modus);
    await gehe(page, "/auswertungen/liquiditaet?szenario=alle&tage=30");
    await expect(page.locator(".liq-kurve .line-vergleich")).toHaveCount(1);
    expect(await axeVerstoesse(page)).toEqual([]);
  });
}

test("Liquidität am Handy: das Szenario steht ganz im Bild", async ({ page }) => {
  await page.setViewportSize(HANDY);
  await gehe(page, "/auswertungen/liquiditaet?szenario=alle&tage=30");
  for (const element of [
    page.getByRole("combobox", { name: "Szenario: Kunde zahlt später" }),
    page.getByLabel("Tage später"),
    page.locator(".saldo-legende"),
  ]) {
    const box = await element.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(HANDY.width);
  }
});
