import { expect, type Page } from "@playwright/test";
import type postgres from "postgres";
import { gehe, warteAufSeite } from "./warten.ts";

/*
 * Weiterberechnung (#1519) durch die Oberfläche: einen gebuchten Beleg über 100,00 € auf zwei Kunden aufteilen, am Beleg und
 * am Kontakt abrechnen, einen Entwurf löschen und den Beleg stornieren. Läuft in beleg-storno.spec.ts.
 */

/** Beleg und Buchung samt Siegel: Daran darf keine Weiterberechnung etwas ändern */
async function gebuchterStand(sql: postgres.Sql, documentId: string) {
  const [beleg] = await sql`select * from documents where id = ${documentId}`;
  const buchungen = await sql`select e.*, l.account, l.debit, l.credit from journal_entries e join journal_lines l on l.entry_id = e.id
    where e.source_id = ${documentId} order by e.id, l.account`;
  return { beleg, buchungen: [...buchungen] };
}

const karte = (page: Page) => page.getByRole("region", { name: "Weiterberechnung an Kunden" });

/** Füllt das offene Formular „An Kunden weiterberechnen“ und legt an */
async function anlegen(page: Page, felder: { kunde: string; menge: string; anteil: string; preis?: string }) {
  const form = page.getByRole("form", { name: "An Kunden weiterberechnen" });
  await form.getByLabel("Kunde", { exact: true }).fill(felder.kunde);
  await page.getByRole("option", { name: felder.kunde }).click();
  await form.getByLabel("Bezeichnung", { exact: true }).fill("Access Point");
  await form.getByLabel("Menge", { exact: true }).fill(felder.menge);
  await form.getByLabel("Kostenanteil", { exact: true }).fill(felder.anteil);
  if (felder.preis) await form.getByLabel("Einzelpreis netto", { exact: true }).fill(felder.preis);
  await form.getByRole("button", { name: "Weiterberechnung anlegen" }).click();
}

async function entwurfAnlegen(page: Page): Promise<string> {
  const dialog = page.getByRole("dialog", { name: "Weiterberechnungen abrechnen" });
  await expect(dialog.getByRole("checkbox")).toBeChecked();
  await dialog.getByRole("button", { name: "Rechnungsentwurf anlegen" }).click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  return page.url().split("/").at(-1)!;
}

export async function weiterberechnen(page: Page, sql: postgres.Sql, documentId: string, lieferant: string): Promise<void> {
  const kunde = async (name: string): Promise<string> => {
    const [row] = await sql`insert into contacts (name, strasse, plz, ort, land, is_customer)
      values (${name}, 'Hafenstraße 5', '20457', 'Hamburg', 'DE', true) returning id`;
    return row!.id;
  };
  await kunde("Nordwerk Software GmbH");
  const rhein = await kunde("Rheinpixel GmbH");
  const vorher = await gebuchterStand(sql, documentId);

  // Ohne Weiterberechnung steht keine Karte da; das Menü öffnet sie mit dem Fokus im Feld „Kunde“
  await gehe(page, `/belege/${documentId}`);
  await expect(karte(page)).toHaveCount(0);
  await page.locator(".page-head").getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "An Kunden weiterberechnen" }).click();
  await expect(karte(page).getByLabel("Kunde", { exact: true })).toBeFocused();

  // 5 von 10 Stück an den ersten Kunden, mit Aufschlag; der Rest über 50,00 € hinaus wird abgelehnt
  await anlegen(page, { kunde: "Nordwerk Software GmbH", menge: "5", anteil: "50", preis: "12" });
  await expect(karte(page)).toContainText(/0,00\s€ von 100,00\s€ Kosten weiterberechnet, 50,00\s€ noch abzurechnen, 50,00\s€ frei/);

  // Nach dem Neuladen die einzige entfernt: Die Karte bleibt mit der Meldung stehen, der Fokus geht auf sie
  await gehe(page, `/belege/${documentId}`);
  await karte(page).getByRole("button", { name: "Aktionen für 5 Stk. Access Point an Nordwerk Software GmbH" }).click();
  await page.getByRole("menuitem", { name: "Entfernen" }).click();
  await page.getByRole("dialog", { name: "Weiterberechnung entfernen?" }).getByRole("button", { name: "Entfernen" }).click();
  await expect(karte(page).getByText("Weiterberechnung entfernt.")).toBeFocused();
  await karte(page).getByRole("button", { name: "An Kunden weiterberechnen" }).click();
  await anlegen(page, { kunde: "Nordwerk Software GmbH", menge: "5", anteil: "50", preis: "12" });
  await karte(page).getByRole("button", { name: "Weiteren Teil weiterberechnen" }).click();
  await anlegen(page, { kunde: "Rheinpixel GmbH", menge: "5", anteil: "50,01" });
  await expect(karte(page).getByText(/Trag höchstens 50,00\s€ ein\./)).toBeVisible();
  await anlegen(page, { kunde: "Rheinpixel GmbH", menge: "5", anteil: "50" });
  await expect(karte(page)).toContainText(/100,00\s€ noch abzurechnen/);
  await expect(karte(page).getByRole("button", { name: "Weiteren Teil weiterberechnen" })).toHaveCount(0);

  // Am Beleg abrechnen: Der Entwurf nennt Bezeichnung und Verkaufspreis, der Lieferant steht nur in der Karte mit Link
  await karte(page).getByRole("button", { name: "5 Stk. Access Point an Nordwerk Software GmbH abrechnen" }).click();
  const entwurf = await entwurfAnlegen(page);
  await expect(page.getByLabel("Bezeichnung Position 1")).toHaveValue("Access Point");
  const enthalten = page.getByRole("region", { name: "Enthaltene Weiterberechnungen" });
  await expect(enthalten).toContainText(/Kostenanteil 50,00\s€ · Verkaufspreis 60,00\s€ netto/);
  await enthalten.getByRole("link", { name: lieferant }).click();
  await page.waitForURL(`**/belege/${documentId}`);
  await warteAufSeite(page);
  await expect(karte(page)).toContainText(/50,00\s€ von 100,00\s€ Kosten weiterberechnet/);

  // Der Filter der Belegliste findet, was noch auf keiner Rechnung steht
  await gehe(page, "/belege");
  await page.getByRole("navigation", { name: "Filter" }).getByRole("link", { name: "Abzurechnen · 1" }).click();
  await expect(page).toHaveURL(/status=weiterberechnung-offen/);
  await expect(page.getByText(lieferant)).toBeVisible();

  // Den zweiten Kunden von seinem Kontakt aus abrechnen: Damit ist der Beleg ganz weiterberechnet
  await gehe(page, `/kontakte/${rhein}`);
  await page.getByRole("button", { name: /Weiterberechnungen · 50,00\s€ offen/ }).click();
  await entwurfAnlegen(page);
  await gehe(page, `/belege/${documentId}`);
  await expect(karte(page)).toContainText("Vollständig weiterberechnet.");
  await expect(karte(page).getByRole("link", { name: "Rechnungsentwurf" })).toHaveCount(2);
  expect(await gebuchterStand(sql, documentId)).toEqual(vorher);

  // Entwurf gelöscht: wieder offen. Der Storno des Belegs nennt beides vorher und lässt den anderen Entwurf stehen
  const rechnungen = await import("../src/server/modules/rechnungen/index.ts");
  await rechnungen.deleteDraft("e2e-storno", entwurf);
  await gehe(page, `/belege/${documentId}`);
  await expect(karte(page)).toContainText(/50,00\s€ von 100,00\s€ Kosten weiterberechnet, 50,00\s€ noch abzurechnen/);
  // Ein offenes Formular schließt der Storno: Die Zeile zeigt danach „Entfallen“
  await karte(page).getByRole("button", { name: "Aktionen für 5 Stk. Access Point an Nordwerk Software GmbH" }).click();
  await page.getByRole("menuitem", { name: "Ändern" }).click();
  await expect(page.getByRole("form", { name: "Weiterberechnung ändern" })).toBeVisible();
  await page.getByRole("button", { name: "Beleg stornieren", exact: true }).click();
  const storno = page.getByRole("dialog", { name: "Beleg stornieren?" });
  await expect(storno).toContainText(
    /Die offene Weiterberechnung an Nordwerk Software GmbH über 60,00\s€ netto entfällt\. Bestehen bleibt: Rechnungsentwurf an Rheinpixel GmbH\./,
  );
  await storno.getByRole("button", { name: /Stornieren/ }).click();
  await expect(karte(page).getByText("Entfallen", { exact: true })).toBeVisible();
  await expect(karte(page).getByRole("link", { name: "Rechnungsentwurf" })).toHaveCount(1);
  await expect(karte(page).getByRole("button", { name: /abrechnen$/ })).toHaveCount(0);
}
