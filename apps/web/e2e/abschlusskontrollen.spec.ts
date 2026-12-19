import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { testClient } from "../src/server/test-db-client.ts";
import { MONTHS } from "@haben/core";
import { currentDay } from "./daten.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { bestaetigen, einrichten } from "./einrichtung.ts";
import { gehe } from "./warten.ts";

const axe = async (page: Page) => (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations;

// Lohn im laufenden Monat wie in gmbh-lohn.spec.ts: Jahreswerte gibt es nur ab dem laufenden Jahr
const [jahr, monat] = currentDay().split("-").map(Number) as [number, number];
const mm = String(monat).padStart(2, "0");
const monatsname = `${MONTHS[monat - 1]} ${jahr}`;

test("Externe Lohnmonate und der Vermerk „kein Lohn in Haben“ erscheinen als Hinweis statt als Sperre", async ({ page }) => {
  await einrichten(page);
  const firma = page.getByRole("form", { name: "Firmendaten" });
  await firma.getByLabel("Rechtsform").selectOption("gmbh");
  await firma.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Firmendaten gespeichert.")).toBeVisible();
  const sql = testClient(databaseUrlFuer("abschlusskontrollen"), { max: 1 });
  let erikaId = "";
  try {
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'e2e-abschluss', true)`;
      await tx`insert into employees (personalnummer, vorname, nachname, geburtsdatum, steuer_id, steuerklasse, art, monatsgehalt,
        krankenversicherung, statusfeststellung, eintritt, austritt)
        values (1, 'Max', 'Beispiel', '1985-03-27', '86095742719', 1, 'ggf', 10000, 'privat', 'versicherungsfrei', '2025-12-01', '2025-12-31')`;
      const [erika] = await tx`insert into employees (personalnummer, vorname, nachname, geburtsdatum, steuer_id, steuerklasse, art, monatsgehalt,
        krankenversicherung, statusfeststellung, eintritt, austritt, strasse, plz, ort)
        values (2, 'Erika', 'Kanzlei', '1980-04-12', '86095742719', 1, 'ggf', 10000, 'privat', 'versicherungsfrei', ${`${jahr}-${mm}-01`}, null,
          'Lindenweg 1', '93047', 'Regensburg') returning id`;
      erikaId = erika!.id;
    });
  } finally {
    await sql.end();
  }
  await gehe(page, "/abschluss/2025");
  const offen = page.getByRole("region", { name: "Offene Punkte" });
  await expect(offen).toContainText("Max Beispiel: Lohn 2025 für Monat 12 gilt als extern; die externe Abrechnung ist hier nicht geprüft.");
  await expect(page.getByRole("button", { name: "2025 abschließen", exact: true })).toBeEnabled();
  expect(await axe(page)).toEqual([]);
  await page.getByRole("button", { name: "2025 abschließen", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Jahr 2025 endgültig abschließen?" });
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "2025 abschließen", exact: true }).click();
  await expect(page.getByText("Das Jahr 2025 ist abgeschlossen.", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Jahr abschließen" })).toContainText("Die Buchungen sind seitdem unverändert.");

  /*
   * Entscheidung des Maintainers zu #2100: Erikas Lohn rechnet ab diesem Monat die Kanzlei ab. Haben hatte ihn schon
   * festgeschrieben und storniert; ohne Ersatz sperrt der Monat, bis der Vermerk „kein Lohn in Haben“ ihn als extern nennt.
   */
  await gehe(page, `/lohn?jahr=${jahr}&monat=${monat}`);
  const lauf = page.getByRole("form", { name: `${monatsname} abrechnen` });
  await lauf.getByLabel("Zahltag").fill(`${jahr}-${mm}-28`);
  await lauf.getByRole("button", { name: "Monat abrechnen" }).click();
  await expect(page.getByText("Ein Entwurf angelegt.")).toBeVisible();
  const erika = page.getByRole("region", { name: "Erika Kanzlei" });
  const abrechnung = erika.getByRole("region", { name: /^1\. Abrechnung/ });
  await abrechnung.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(abrechnung.getByText("Festgeschrieben und gebucht", { exact: true })).toBeVisible();
  await abrechnung.getByRole("button", { name: "Stornieren" }).click();
  await page.getByRole("dialog").getByLabel("Grund des Stornos").fill("Abrechnung übernimmt die Kanzlei");
  await bestaetigen(page, "Stornieren");
  await expect(erika.getByText(/^Storniert am/)).toBeVisible();
  await erika.getByRole("button", { name: "Entwurf löschen" }).click();
  await bestaetigen(page, "Entwurf löschen");
  await expect(erika.getByRole("button", { name: "Entwurf löschen" })).toHaveCount(0);

  await gehe(page, `/abschluss/${jahr}`);
  await expect(offen).toContainText(`Erika Kanzlei: Lohn ${jahr} fehlt oder ist noch nicht endgültig für Monat ${mm}`);

  await gehe(page, `/lohn/mitarbeiter/${erikaId}`);
  const vermerke = page.getByRole("form", { name: "Kein Lohn in Haben" });
  await vermerke.getByRole("button", { name: "Zeitraum hinzufügen" }).click();
  await vermerke.getByLabel("Grund").selectOption({ label: "Extern abgerechnet" });
  await expect(vermerke.getByRole("checkbox", { name: "Ohne Ende" })).toBeChecked();
  await vermerke.getByLabel("Von").click();
  await page.getByRole("dialog", { name: "Monat wählen" }).getByRole("button", { name: monatsname }).click();
  await vermerke.getByRole("button", { name: "Vermerke speichern" }).click();
  await expect(page.getByText("Vermerke gespeichert.")).toBeVisible();
  expect(await axe(page), "/lohn/mitarbeiter mit Vermerk").toEqual([]);

  await gehe(page, `/abschluss/${jahr}`);
  await expect(offen).toContainText(new RegExp(`Erika Kanzlei: Lohn ${jahr} für Monat ${mm}.* laut Vermerk extern abgerechnet \\(ab ${monatsname}\\)`));
  await expect(offen).not.toContainText(`Erika Kanzlei: Lohn ${jahr} fehlt`);
});
