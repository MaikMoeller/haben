import { expect, type Page } from "@playwright/test";
import { buchungsabruf, serverAnhalten, umsatzWaehlen } from "./bank-panel.ts";
import { abgearbeitet, gehe } from "./warten.ts";

/* Daten und Schritte zu bank-bestaetigen.spec.ts; die Umgebung (Datenbank, Schlüssel) setzt der Test, bevor er sie aufruft */

/** Datum, Gegenpartei, Verwendungszweck und Betrag eines Eingangs */
export type DkbZeile = [datum: string, name: string, zweck: string, betrag: string];

export function dkbCsv(rows: readonly DkbZeile[]) {
  const header = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  const body = rows
    .map(([date, name, purpose, amount]) =>
      [date, date, "Gebucht", name, "Mustermann IT", purpose, "Eingang", "", amount, "", "", ""].map((c) => `"${c}"`).join(";"),
    )
    .join("\n");
  return { bytes: new TextEncoder().encode(`﻿${header}${columns}${body}\n`), filename: "auszug.csv" };
}

/** Ein Übertrag vom Konto der Datei auf ein zweites, neues Konto: Ausgang dort, Eingang hier, jeweils mit dem anderen Konto als Gegenkonto */
export async function uebertragAnlegen(actor: string) {
  const bank = await import("../src/server/modules/bank/index.ts");
  const csv = (kontoIban: string, zeile: string[]) => {
    const header = `"Girokonto";"${kontoIban}"\n""\n`;
    const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
    return { bytes: new TextEncoder().encode(`﻿${header}${columns}${zeile.map((c) => `"${c}"`).join(";")}\n`), filename: "uebertrag.csv" };
  };
  const zweck = "Uebertrag Ruecklage";
  await bank.importStatement(
    actor,
    csv("DE12 1203 0000 1234 5678 90", [
      "20.10.26",
      "20.10.26",
      "Gebucht",
      "Mustermann IT",
      "Ruecklagenkonto",
      zweck,
      "Ausgang",
      "DE02120300000000202051",
      "-600,00",
      "",
      "",
      "",
    ]),
    null,
  );
  await bank.importStatement(
    actor,
    csv("DE02 1203 0000 0000 2020 51", [
      "21.10.26",
      "21.10.26",
      "Gebucht",
      "Mustermann IT",
      "Mustermann IT",
      zweck,
      "Eingang",
      "DE12120300001234567890",
      "600,00",
      "",
      "",
      "",
    ]),
    null,
  );
}

/**
 * Bestätigen je Zeile (#1631): der Knopf am Ende der Zeile und Enter auf dem gewählten Umsatz mit Fokus. Erika Beispiel hat
 * schon gebuchte Eingänge auf „Erlöse 19 %“, daraus lernt Haben den Vorschlag für die neuen.
 */
export async function zeileBestaetigen(page: Page, actor: string) {
  const bank = await import("../src/server/modules/bank/index.ts");
  const zeilen: DkbZeile[] = [
    ["12.10.26", "Erika Beispiel", "Wartung eins", "119,00"],
    ["11.10.26", "Erika Beispiel", "Wartung zwei", "119,00"],
    ["10.10.26", "Erika Beispiel", "Wartung drei", "119,00"],
    ["09.10.26", "Erika Beispiel", "Wartung vier", "119,00"],
    ["08.10.26", "Erika Beispiel", "Wartung fünf", "119,00"],
    ["07.10.26", "Erika Beispiel", "Wartung sechs", "119,00"],
    ["06.10.26", "Erika Beispiel", "Wartung sieben", "119,00"],
  ];
  await bank.importStatement(actor, dkbCsv(zeilen), null);
  await gehe(page, "/bank?filter=alle");
  const zeile = (zweck: string) => page.locator(".tx-wrap").filter({ hasText: zweck });
  const link = (zweck: string) => zeile(zweck).getByRole("link");
  const knopf = (zweck: string) => zeile(zweck).getByRole("button", { name: "Bestätigen: Erika Beispiel, Erlöse 19 %", exact: true });
  /** Der Umsatz steht im Panel, und Enter auf seiner Zeile wirkt */
  const gewaehlt = async (zweck: string) => {
    await expect(link(zweck)).toContainClass("selected");
    await abgearbeitet(page);
  };
  const gebucht = page.getByText("Ein Umsatz bestätigt und gebucht.");

  // Der Knopf steht nur bei einem bestätigbaren Vorschlag; am Handy bleibt neben ihm Platz für die Gegenpartei
  await expect(knopf("Wartung eins")).toBeVisible();
  await expect(zeile("Etwas anderes").getByRole("button")).toHaveCount(0);
  const breite = page.viewportSize();
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await zeile("Wartung eins")
      .locator(".tx-name")
      .evaluate((e) => e.clientWidth),
  ).toBeGreaterThan(160);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  // Klick bucht nur diesen Umsatz: Die Markierung eines anderen bleibt, der Fokus geht zum nächsten Vorschlag, nicht zum ersten.
  // Die Meldung über der Liste holt die Seite dabei nicht nach oben
  await page.setViewportSize({ width: 1280, height: 420 });
  await umsatzWaehlen(link("Wartung zwei"));
  await zeile("Wartung vier").getByRole("checkbox").check();
  await knopf("Wartung zwei").click();
  await expect(gebucht).toBeAttached();
  await expect(zeile("Wartung zwei")).toContainText("Zugeordnet");
  await expect(knopf("Wartung zwei")).toHaveCount(0);
  await expect(zeile("Wartung vier").getByRole("checkbox")).toBeChecked();
  await expect(zeile("Wartung eins")).not.toContainText("Zugeordnet");
  await expect(link("Wartung drei")).toBeFocused();
  await expect(link("Wartung drei")).toBeInViewport();
  if (breite) await page.setViewportSize(breite);

  // Das erste Enter wählt den Umsatz, gehalten bucht es nichts; erst das zweite bestätigt
  await page.keyboard.down("Enter");
  await gewaehlt("Wartung drei");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await abgearbeitet(page);
  await expect(knopf("Wartung drei")).not.toHaveAttribute("aria-disabled");
  await page.keyboard.press("Enter");
  await expect(zeile("Wartung drei")).toContainText("Zugeordnet");
  await expect(link("Wartung vier")).toBeFocused();

  // J wählt und nimmt den Fokus mit, ein Enter genügt dann
  await page.keyboard.press("j");
  await gewaehlt("Wartung vier");
  await expect(link("Wartung vier")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(zeile("Wartung vier")).toContainText("Zugeordnet");
  await expect(link("Wartung fünf")).toBeFocused();

  // Im Filter „Offen“ verschwindet die gebuchte Zeile: J geht von der Zeile mit Fokus aus, nicht vom Anfang der Liste
  await gehe(page, "/bank");
  await umsatzWaehlen(link("Wartung fünf"));
  await abgearbeitet(page);
  await page.keyboard.press("Enter");
  await expect(zeile("Wartung fünf")).toHaveCount(0);
  await expect(link("Wartung sechs")).toBeFocused();
  await page.keyboard.press("j");
  await gewaehlt("Wartung sechs");

  // Enter auf dem Haken: Solange die Buchung läuft, behält er den Fokus. Ein zweites Enter bucht weder ihn noch den Umsatz im
  // Panel; danach geht der Fokus wieder von vorn
  const server = await serverAnhalten(page, buchungsabruf);
  server.anhalten();
  await knopf("Wartung sieben").focus();
  await page.keyboard.press("Enter");
  await server.wartet();
  await expect(knopf("Wartung sieben")).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("complementary", { name: "Zuordnung" })).toHaveAttribute("aria-busy", "true");
  await page.keyboard.press("Enter");
  await expect(knopf("Wartung sieben")).toBeFocused();
  await server.freigeben();
  await expect(zeile("Wartung sieben")).toHaveCount(0);
  await expect(link("Wartung eins")).toBeFocused();
  await expect(page.locator(".tx-row")).toHaveCount(2);

  // Ohne gewählten Umsatz zeigt das Panel nur eine Vorauswahl. Nach ihrem Haken wählt das nächste Enter den nachgerückten erst aus
  await gehe(page, "/bank");
  await expect(link("Wartung eins")).toContainClass("selected");
  await abgearbeitet(page);
  await knopf("Wartung eins").click();
  await expect(zeile("Wartung eins")).toHaveCount(0);
  await expect(link("Wartung sechs")).toBeFocused();
  await gewaehlt("Wartung sechs");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/[?&]umsatz=/);
  await abgearbeitet(page);
  await expect(knopf("Wartung sechs")).toBeVisible();

  // Nach dem letzten Vorschlag steht der Fokus auf der Meldung statt am Anfang der Seite
  await page.keyboard.press("Enter");
  await expect(zeile("Wartung sechs")).toHaveCount(0);
  await expect(gebucht).toBeFocused();
}
