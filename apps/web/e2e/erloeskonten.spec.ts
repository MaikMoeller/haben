import { expect, test } from "@playwright/test";
import { SESSION } from "./daten.ts";
import { bestaetigen, editorMenue, kundeWaehlen, ohneAxeVerstoesse } from "./einrichtung.ts";
import { editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import { pickOption } from "./pick-option.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { gehe, warteAufHydrierung } from "./warten.ts";

/*
 * Eigene Erlöskonten (#1281): unter Einstellungen anlegen und im Rechnungsentwurf je Position wählen. Entwurf und Konto sind am Ende
 * gelöscht. Was gebucht wird, prüft rechnungen/rechnungs-erloeskonten.test.ts.
 */

test.use({ storageState: SESSION });

test("Eigenes Erlöskonto anlegen, an der Position wählen und behalten, bis der Steuersatz wechselt (#1281)", async ({ page }) => {
  await gehe(page, "/einstellungen?bereich=konten");
  const karte = page.getByRole("region", { name: "Eigene Konten", exact: true });
  const neu = karte.getByRole("form", { name: "Neues Konto" });
  const nummer = neu.getByLabel("Kontonummer");
  await neu.getByLabel("Elternkategorie").selectOption({ label: "Erlöse 19 % USt" });
  await nummer.fill("8302");
  await neu.getByLabel("Name", { exact: true }).fill("Erlöse Workshops");
  await neu.getByRole("button", { name: "Konto anlegen" }).click();
  await expect(nummer).toHaveAccessibleDescription(/Unter „Erlöse 19 % USt“ passen/);
  await nummer.fill("8410");
  await neu.getByRole("button", { name: "Konto anlegen" }).click();
  await expect(page.getByText("Konto 8410 angelegt.")).toBeVisible();

  await gehe(page, "/rechnungen/neu");
  await kundeWaehlen(page, "Nordwerk Software GmbH · Hamburg");
  await bezeichnungFeld(page, 1).fill("Workshop");
  await page.getByLabel("Einzelpreis netto Position 1 in Euro").fill("100,00");
  await editorAbschnittOeffnen(page, "Erlöskonten");
  const konto = page.getByLabel("Erlöskonto Position 1", { exact: true });
  await expect(konto).toHaveValue("");
  await konto.selectOption({ label: "8410 Erlöse Workshops" });
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  const entwurf = new URL(page.url()).pathname;
  await page.reload();
  await warteAufHydrierung(page);
  await editorAbschnittOeffnen(page, "Erlöskonten");
  await expect(konto.locator("option:checked")).toHaveText("8410 Erlöse Workshops");
  // Ganz unten verdeckt die Aktionsleiste am Handy kein Feld halb, sonst zählt es als zu kleines Ziel
  await ohneAxeVerstoesse(page, [entwurf, "/einstellungen?bereich=konten"], { unten: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await gehe(page, entwurf);
  await editorAbschnittOeffnen(page, "Erlöskonten");

  // Zu 7 % gibt es kein eigenes Konto: Der Abschnitt verschwindet, gespeichert wird das Standardkonto
  const satz = page.getByRole("combobox", { name: "Steuersatz Position 1", exact: true });
  await pickOption(satz, "7 %");
  await expect(konto).toHaveCount(0);
  await expect(page.getByText("Das Erlöskonto von Position 1 passt nicht mehr zu Steuer oder Rechnungsart.")).toBeVisible();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText("Entwurf gespeichert.")).toBeVisible();
  await page.reload();
  await warteAufHydrierung(page);
  await pickOption(satz, "19 %");
  await editorAbschnittOeffnen(page, "Erlöskonten");
  await expect(konto).toHaveValue("");

  await editorMenue(page, "Entwurf löschen");
  await bestaetigen(page, "Entwurf löschen");
  await page.waitForURL(/\/rechnungen$/);
  await gehe(page, "/einstellungen?bereich=konten");
  await page.getByRole("button", { name: "Konto 8410 löschen" }).click();
  await bestaetigen(page, "Löschen");
  await expect(page.getByText("Konto 8410 gelöscht.")).toBeVisible();
});
