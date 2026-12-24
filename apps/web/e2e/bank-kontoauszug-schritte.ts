import { expect, type Page } from "@playwright/test";
import { gehe } from "./warten.ts";

/**
 * Kontoauszug als Datei (#2546): hochladen, die Umsätze des Zeitraums sind vorgewählt, der Saldenhinweis nennt die
 * Abweichung; speichern, festschreiben und stornieren. Am Umsatz steht der Auszug, der Filter „Ohne Auszug“ blendet ihn aus.
 * Läuft als Schritt in bank-dubletten.spec.ts mit eigenem Konto: Die Ports für eigene Durchläufe (E2E_PORT + 1 bis 99) sind vergeben.
 */

/** Konto mit drei importierten Umsätzen: zwei im Oktober, einer Anfang November. Aus dem Seed der Spec, solange die Datenbank offen ist */
export async function kontoauszugKontoAnlegen(): Promise<string> {
  const bank = await import("../src/server/modules/bank/index.ts");
  const kopf = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  const zeilen = [
    ["02.10.26", "Erika Beispiel", "Mustermann IT", "Rechnung 2026-041", "238,00"],
    ["15.10.26", "Mustermann IT", "Hafen Immobilien GmbH", "Miete Oktober", "-119,00"],
    ["03.11.26", "Mustermann IT", "Funknetz Mobil GmbH", "Mobilfunk", "-20,00"],
  ].map(([tag, zahler, empfaenger, zweck, betrag]) =>
    [tag, tag, "Gebucht", zahler, empfaenger, zweck, betrag!.startsWith("-") ? "Ausgang" : "Eingang", "", betrag, "", "", ""].map((c) => `"${c}"`).join(";"),
  );
  const bytes = new TextEncoder().encode(`﻿${kopf}${zeilen.join("\n")}\n`);
  const { accountId } = await bank.importStatement("system:bank-kontoauszug-e2e", { bytes, filename: "umsaetze.csv" }, null);
  return accountId;
}

export async function kontoauszugPruefen(page: Page, kontoId: string): Promise<void> {
  await gehe(page, `/bank?konto=${kontoId}`);
  await page.getByRole("button", { name: /Aktionen für/ }).click();
  await page.getByRole("menuitem", { name: "Kontoauszüge" }).click();
  await expect(page.getByRole("heading", { name: "Kontoauszüge", level: 1 })).toBeVisible();

  // Ohne Auszug steht der Knopf im Seitenkopf und im Leerzustand
  await expect(page.getByRole("button", { name: "Auszug hochladen" })).toHaveCount(2);
  await page.getByRole("button", { name: "Auszug hochladen" }).first().click();
  const dialog = page.getByRole("dialog", { name: /Auszug hochladen/ });
  await dialog.getByRole("button", { name: "Als Entwurf speichern" }).click();
  await expect(dialog.getByLabel("Datei")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog).toContainText("Wähle die Datei des Kontoauszugs.");

  await dialog.getByLabel("Datei").setInputFiles({ name: "auszug-oktober.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7\n%%EOF") });
  await dialog.getByRole("textbox", { name: "Zeitraum von" }).fill("01.10.2026");
  await dialog.getByRole("textbox", { name: "Zeitraum bis" }).fill("31.10.2026");
  await dialog.getByLabel("Auszugsnummer").fill("10/2026");
  await dialog.getByLabel("Anfangssaldo (€)").fill("1.000,00");
  await dialog.getByLabel("Endsaldo (€)").fill("1.099,00");

  const umsaetze = dialog.getByRole("group", { name: "Umsätze auf diesem Auszug" });
  await expect(umsaetze.getByRole("checkbox", { name: /Erika Beispiel/ })).toBeChecked();
  await expect(umsaetze.getByRole("checkbox", { name: /Hafen Immobilien/ })).toBeChecked();
  // Außerhalb des Zeitraums: angeboten, gekennzeichnet, nicht vorgewählt
  await expect(umsaetze.getByRole("checkbox", { name: /Funknetz Mobil GmbH.*außerhalb des Zeitraums/ })).not.toBeChecked();
  await expect(dialog.getByRole("status")).toHaveText(
    /2 Umsätze gewählt, Summe 119,00\s€\.\s*Anfangssaldo und Umsätze weichen um \+20,00\s€ vom Endsaldo ab\./,
  );
  await umsaetze.getByRole("checkbox", { name: /Funknetz Mobil/ }).check();
  await expect(dialog.getByRole("status")).not.toContainText("weichen");

  // Ein Datum, das es nicht gibt, hält das Speichern an und steht am Feld; sonst gälte still der vorige Zeitraum
  const ende = dialog.getByRole("textbox", { name: "Zeitraum bis" });
  await ende.fill("31.11.2026");
  await dialog.getByRole("button", { name: "Als Entwurf speichern" }).click();
  await expect(ende).toHaveAttribute("aria-invalid", "true");
  await expect(ende).toBeFocused();
  await ende.fill("31.10.2026");

  await dialog.getByRole("button", { name: "Als Entwurf speichern" }).click();
  const liste = page.getByRole("region", { name: "Hochgeladene Kontoauszüge" });
  const zeile = liste.getByRole("row", { name: /Auszug 10\/2026/ });
  await expect(zeile).toContainText("Entwurf");

  await zeile.getByRole("button", { name: /Aktionen für Auszug 10\/2026/ }).click();
  await page.getByRole("menuitem", { name: "Festschreiben …" }).click();
  // Die Rückfrage nennt, was festgeschrieben wird
  await expect(page.getByRole("dialog")).toContainText("Girokonto");
  await expect(page.getByRole("dialog")).toContainText("Endsaldo");
  await page.getByRole("dialog").getByRole("button", { name: "Festschreiben" }).click();
  await expect(zeile).toContainText("Festgeschrieben");

  // Die Datei kommt so zurück, wie sie hochgeladen wurde
  const href = await zeile.getByRole("link", { name: /Auszug 10\/2026/ }).getAttribute("href");
  const datei = await page.request.get(href!);
  expect(datei.headers()["content-type"]).toBe("application/pdf");
  expect(await datei.text()).toContain("%PDF-1.7");

  await gehe(page, `/bank?konto=${kontoId}&filter=alle`);
  await expect(page.getByRole("complementary").getByRole("link", { name: /Auszug 10\/2026/ })).toBeVisible();
  await gehe(page, `/bank?konto=${kontoId}&filter=alle&ohneauszug=true`);
  await expect(page.getByRole("region", { name: "Umsätze", exact: true })).not.toContainText("Erika Beispiel");

  await gehe(page, `/bank/auszuege?konto=${kontoId}`);
  await zeile.getByRole("button", { name: /Aktionen für Auszug 10\/2026/ }).click();
  await page.getByRole("menuitem", { name: "Stornieren …" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Stornieren" }).click();
  await expect(zeile).toContainText("Storniert");
  await gehe(page, `/bank?konto=${kontoId}&filter=alle&ohneauszug=true`);
  await expect(page.getByRole("region", { name: "Umsätze", exact: true })).toContainText("Erika Beispiel");
}
