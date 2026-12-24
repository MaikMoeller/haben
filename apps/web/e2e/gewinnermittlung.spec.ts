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
    // Bestand aus der Zeit vor einem Wechsel von SKR04 auf SKR03: Der Entwurf nennt ihn, rechnet ihn aber nicht um (#3858)
    await sql`update company set kontenrahmen = 'SKR04'`;
    await sql.begin(async (tx) => {
      const [e] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values (${`${currentYear() - 1}-12-30`}, 'Geld unterwegs', 'manuell', gen_random_uuid(), 'SKR04') returning id`;
      await tx`insert into journal_lines (entry_id, account, debit, credit) values (${e!.id}, '1460', 100000, 0),
        (${e!.id}, '3300', 0, 40000), (${e!.id}, '2180', 0, 60000)`;
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
    });
    await sql`update company set kontenrahmen = 'SKR03'`;
    await sql`insert into year_closings(year) values(${currentYear() - 1})`;
    await page.getByRole("button", { name: "Entwurf neu erzeugen" }).click();
    await page.getByRole("button", { name: "Eröffnungsentwurf erzeugen" }).click();
    const frueher = page.getByRole("listitem").filter({ hasText: "Bestände aus SKR04 sind nicht übernommen" });
    await expect(frueher.getByRole("term")).toHaveText(["1460 Geldtransit", /^3300 Verbindlichkeiten aus Lieferungen und Leistungen/]);
    await expect(frueher.getByRole("definition")).toHaveText([/^1\.000,00\s€$/, /^-400,00\s€$/]);
    // Lange Kontonamen brechen um, statt den Betrag aus der Karte zu schieben
    await page.setViewportSize({ width: 320, height: 720 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.getByLabel("Konto 1", { exact: true })).toHaveCount(0);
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
    await expect(page.getByRole("region", { name: "Anlage EÜR", exact: true })).toHaveCount(0);
    const est = page.getByRole("region", { name: "Für die Einkommensteuer", exact: true });
    await expect(est.getByRole("rowheader", { name: "Steuerlicher Gewinn", exact: true })).toBeVisible();
    await expect(est.getByRole("row", { name: /Darin enthaltener Übergangsgewinn/ })).toContainText("100,01");
    await expect(est).not.toContainText("laut EÜR");
    expect(await axeVerstoesse(page)).toEqual([]);
  } finally {
    await sql.end();
  }
});
