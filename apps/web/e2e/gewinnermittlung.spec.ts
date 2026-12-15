import { test, expect } from "@playwright/test";
import { einrichten, axeVerstoesse } from "./einrichtung.ts";
import { currentYear } from "./daten.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { testClient } from "../src/server/test-db-client.ts";

/** Eigene Datenbank und Server: Entwurf, Vorjahressperre, geprüfter Wechsel und unveränderliche Anzeige (#418). */
test("Bilanzbeginn prüfen und festschreiben, frühere EÜR erhalten", async ({ page }) => {
  await einrichten(page);
  await page.goto("/einstellungen?bereich=firma");
  await page.getByRole("link", { name: "Bilanzbeginn vorbereiten" }).click();
  await page.getByRole("radio", { name: "Ich bilanziere bereits / starte direkt mit Bilanz" }).check();
  await page.getByRole("button", { name: "Eröffnungsentwurf erzeugen" }).click();
  await expect(page.getByRole("heading", { name: "Eröffnungsbestände prüfen" })).toBeVisible();
  const unterlagen = page.getByText("Kontoauszüge und offene Rechnungen für Bank", { exact: false });
  await expect(unterlagen).toBeHidden();
  await page.getByText("Welche Unterlagen brauche ich?", { exact: true }).click();
  await expect(unterlagen).toBeVisible();
  await page.getByText("Welche Unterlagen brauche ich?", { exact: true }).click();
  await expect(unterlagen).toBeHidden();
  await expect(page.getByRole("heading", { name: "Übergangsgewinn prüfen" })).toHaveCount(0);
  await page.getByRole("button", { name: "Entwurf neu erzeugen" }).click();
  await page.getByRole("radio", { name: "Bisher EÜR – zur Bilanz wechseln" }).check();
  await page.getByRole("button", { name: "Eröffnungsentwurf erzeugen" }).click();
  await expect(page.getByText(/Das letzte EÜR-Jahr.*noch offen/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Eröffnung prüfen und festschreiben" })).toBeDisabled();
  const sql = testClient(databaseUrlFuer("gewinnermittlung"), { max: 1 });
  try {
    await sql`insert into year_closings(year) values(${currentYear() - 1})`;
    await page.getByRole("button", { name: "Entwurf neu erzeugen" }).click();
    await page.getByRole("button", { name: "Eröffnungsentwurf erzeugen" }).click();
    await page.getByRole("button", { name: "Bestand ergänzen", exact: true }).click();
    await page.getByLabel("Konto 1", { exact: true }).fill("1200");
    await page.getByLabel("Saldo 1 in €").fill("1.000,00");
    await page.getByRole("button", { name: "Übergangsposition ergänzen", exact: true }).click();
    await page.getByLabel("Übergangsposition 1", { exact: true }).fill("Geprüfte Übergangsposition");
    await page.getByLabel("Korrektur 1 in €").fill("100,01");
    await page.getByRole("button", { name: "Eröffnung prüfen und festschreiben" }).click();
    await expect(page.getByLabel("Steuerliche Begründung 1")).toBeFocused();
    await expect(page.getByLabel("Steuerliche Begründung 1")).toHaveAttribute("aria-invalid", "true");
    await page.getByLabel("Steuerliche Begründung 1").fill("Bisherige EÜR-Behandlung anhand der Unterlagen steuerlich geprüft.");
    await expect(page.getByRole("form", { name: "Eröffnungsbilanz prüfen" }).getByText("Bank", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Entwurf neu erzeugen", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Eingaben im Entwurf verwerfen?" })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Abbrechen", exact: true }).click();
    await expect(page.getByLabel("Steuerliche Begründung 1")).toHaveValue("Bisherige EÜR-Behandlung anhand der Unterlagen steuerlich geprüft.");
    await page.getByRole("link", { name: "‹ Firmendaten", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Ohne Speichern verlassen?" })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Abbrechen", exact: true }).click();
    expect(await axeVerstoesse(page)).toEqual([]);
    await page.getByRole("button", { name: "Eröffnung prüfen und festschreiben" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("100,01", { exact: false })).toBeVisible();
    await dialog.getByRole("checkbox").check();
    let freigeben!: () => void;
    const freigabe = new Promise<void>((resolve) => {
      freigeben = resolve;
    });
    await page.route("**/_serverFn/**", async (route) => {
      if (route.request().method() === "POST") await freigabe;
      await route.continue();
    });
    try {
      await dialog.getByRole("button", { name: "Bilanzbeginn festschreiben", exact: true }).click();
      await expect(page.getByLabel("Saldo 1 in €")).toBeDisabled();
    } finally {
      freigeben();
    }
    await expect(page.getByRole("heading", { name: `Bilanzbeginn am 1. Januar ${currentYear()}` })).toBeVisible();
    // Erst nach der Antwort abbauen, damit Playwright keine noch wartende Route automatisch weiterleitet.
    await page.unroute("**/_serverFn/**");
    expect(await sql`select bilanz_ab_jahr,bilanz_einstieg from company`).toEqual([{ bilanz_ab_jahr: currentYear(), bilanz_einstieg: "wechsel" }]);
    expect(await sql`select corrections from accounting_transitions`).toEqual([
      {
        corrections: [
          { bezeichnung: "Geprüfte Übergangsposition", betrag: 10001, begruendung: "Bisherige EÜR-Behandlung anhand der Unterlagen steuerlich geprüft." },
        ],
      },
    ]);
    await page.reload();
    await expect(page.getByRole("button", { name: "Eröffnungsentwurf erzeugen" })).toHaveCount(0);
    await page.goto(`/abschluss/${currentYear()}`);
    await expect(page.getByText("Entwurf für die Steuerberatung: Bilanz und GuV des Einzelunternehmens", { exact: false })).toBeVisible();
    await expect(page.getByRole("link", { name: "Ausschüttung buchen" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /Hinterlegung/ })).toHaveCount(0);
    await page.goto(`/auswertungen/bwa?jahr=${currentYear()}`);
    await expect(page.getByText(/Der Vergleich entfällt, weil/)).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Vergleich", exact: true }).locator("option:checked")).toHaveText(/entfällt/);
    expect(await axeVerstoesse(page)).toEqual([]);
    await page.goto(`/jahreserklaerung/${currentYear()}#est`);
    await expect(page.getByRole("region", { name: "Reihenfolge der Erklärungen" }).getByRole("link", { name: "Anlage EÜR", exact: true })).toHaveCount(0);
    const est = page.getByRole("region", { name: "Für die Einkommensteuer", exact: true });
    await expect(est.getByRole("rowheader", { name: "Steuerlicher Gewinn", exact: true })).toBeVisible();
    await expect(est.getByRole("row", { name: /Darin enthaltener Übergangsgewinn/ })).toContainText("100,01");
    await expect(est).not.toContainText("laut EÜR");
    expect(await axeVerstoesse(page)).toEqual([]);
  } finally {
    await sql.end();
  }
});
