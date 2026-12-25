import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { SESSION } from "./daten.ts";
import { kopfAktion } from "./dauerbeleg.ts";
import { editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import { bestaetigen, kundeWaehlen } from "./einrichtung.ts";
import { dialog, seitenansicht, vorschauKnopf, WCAG } from "./gestaltung.ts";
import { HANDY, LAPTOP } from "./kopfzeile.ts";
import { pickOption } from "./pick-option.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { gehe, warteAufSeite } from "./warten.ts";

/*
 * Vorschau der nächsten Rechnung in der Vorlage (#3829): dieselbe Hülle wie im Rechnungseditor (vorschau.spec.ts), das Blatt
 * zum nächsten Termin mit ersetzten Platzhaltern. Was darauf steht, prüft recurring-preview.test.ts am Lauf. Eigenständig mit
 * der Sitzung aus dem Grundbestand; die Vorlage hier wird am Ende gelöscht.
 */

test.use({ storageState: SESSION });

const NEU = "/rechnungen/wiederkehrend/neu";
/** Weit voraus: An einem erreichten Termin legte der stündliche Lauf eine Rechnung an, und die Vorlage ließe sich nicht löschen */
const [MAI, JUNI] = ["2099-05-31", "2099-06-30"];
const blatt = (page: Page) => page.getByLabel("Vorschau der nächsten Rechnung", { exact: true });

/** Neue Vorlage mit gewähltem Modus der Vorschau; ohne ihn heftet der Grundbestand sie an */
async function neueVorlage(page: Page, viewport: { width: number; height: number }, modus: "ueberblendung" | "angeheftet"): Promise<void> {
  await page.setViewportSize(viewport);
  await page.addInitScript((wert) => localStorage.setItem("haben-vorschau", wert), modus);
  await gehe(page, NEU);
  await page.getByLabel("Nächste Rechnung am").fill(MAI);
  await bezeichnungFeld(page, 1).fill("Wartung {monat} {jahr}");
  await page.getByLabel("Einzelpreis netto Position 1 in Euro").fill("450,00");
}

async function axe(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${v.help} → ${n.target.join(" ")}`));
}

test("Laptop: die Überblendung zeigt die nächste Rechnung mit ersetzten Platzhaltern, schon ohne Kunden", async ({ page }) => {
  await neueVorlage(page, LAPTOP, "ueberblendung");
  await expect(seitenansicht(page)).toHaveCount(0);
  await vorschauKnopf(page).click();
  await expect(blatt(page)).toContainText("Wartung Mai 2099");
  await expect(blatt(page)).toContainText("31.05.2099");
  await expect(blatt(page)).toContainText("[Kunde wählen]");
  await expect(blatt(page)).toContainText("ENTWURF");
  await expect(blatt(page).getByRole("img").first()).toBeVisible();
  // Gestaltung ändert man an einem Beleg oder in den Einstellungen, nicht an der Vorlage
  await expect(dialog(page).getByRole("button", { name: "Gestaltung" })).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(vorschauKnopf(page)).toBeFocused();
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Wartung {monat} {jahr}");
});

test("Laptop: angeheftet folgt das Blatt dem Formular, bleibt ohne Termin stehen und übersteht das Speichern", async ({ page }) => {
  await neueVorlage(page, LAPTOP, "angeheftet");
  await kundeWaehlen(page);
  await expect(blatt(page)).toContainText("Wartung Mai 2099");
  await expect(blatt(page)).not.toContainText("[Kunde wählen]");
  expect(await axe(page)).toEqual([]);

  // Neben der Vorschau ist für die Seitenspalte kein Platz: Die Karte „Nächste Rechnung“ steht unter dem Formular
  const formular = (await page.locator("#recurring-form").boundingBox())!;
  const karte = (await page.getByRole("region", { name: "Nächste Rechnung", exact: true }).boundingBox())!;
  expect(karte.y).toBeGreaterThanOrEqual(formular.y + formular.height);
  expect((await seitenansicht(page).boundingBox())!.x).toBeGreaterThan(formular.x + formular.width);

  const termin = page.getByLabel("Nächste Rechnung am");
  await termin.fill("");
  await expect(seitenansicht(page)).toContainText("Das Blatt zeigt den letzten vollständigen Stand");
  await expect(blatt(page)).toContainText("Wartung Mai 2099");
  await termin.fill(JUNI);
  await expect(blatt(page)).toContainText("Wartung Juni 2099");
  await expect(seitenansicht(page)).not.toContainText("Das Blatt zeigt den letzten vollständigen Stand");
  await expect(seitenansicht(page)).toContainText("Rechnung am 30.06.2099");

  // Liegt der Termin hinter dem Ende, entsteht nichts mehr: kein Blatt und keine Karte, bis das Ende wieder passt
  const ende = page.getByLabel("Letzte Rechnung bis (optional)");
  await ende.fill(MAI);
  await expect(seitenansicht(page)).toContainText("Nach dem 31.05.2099 entsteht keine Rechnung mehr.");
  await expect(blatt(page)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Nächste Rechnung", exact: true })).toHaveCount(0);
  await ende.fill("");
  await expect(blatt(page)).toContainText("Wartung Juni 2099");

  await page.getByLabel("Name der Vorlage", { exact: true }).fill("Serie Vorschau");
  await page.getByRole("button", { name: "Vorlage anlegen", exact: true }).click();
  await page.waitForURL(/\/rechnungen\/wiederkehrend\/[0-9a-f-]{36}$/);
  const url = page.url();
  try {
    await warteAufSeite(page);
    await expect(blatt(page)).toContainText("Wartung Juni 2099");
    // Speichern baut das Formular neu auf; der Knopf im Seitenkopf und die angeheftete Vorschau bleiben
    await bezeichnungFeld(page, 1).fill("Pflege {monat} {jahr}");
    await expect(blatt(page)).toContainText("Pflege Juni 2099");
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await expect(page.getByText("Gespeichert.")).toBeVisible();
    await expect(seitenansicht(page)).toBeVisible();
    await expect(blatt(page)).toContainText("Pflege Juni 2099");
    // Die Vorschau hat nichts angelegt, und der Termin steht noch aus
    await expect(page.getByText("Noch keine. Die erste entsteht am 30.06.2099.")).toBeVisible();
    await expect(termin).toHaveValue("30.06.2099");
    // Am schmalsten Handy stehen Vorschau, Speichern und ⋯ in einer Zeile
    await page.setViewportSize({ width: 320, height: 640 });
    const knoepfe = page.locator(".main > .page-head .editor-actions").getByRole("button").filter({ visible: true });
    await expect(knoepfe).toHaveCount(3);
    const lage = await knoepfe.evaluateAll((alle) => alle.map((knopf) => knopf.getBoundingClientRect()).map(({ top, width }) => ({ top, width })));
    expect(new Set(lage.map(({ top }) => Math.round(top))).size, JSON.stringify(lage)).toBe(1);
    // Speichern ist die Hauptaktion und nicht schmaler als die Vorschau
    expect(Math.abs(lage[0]!.width - lage[1]!.width), JSON.stringify(lage)).toBeLessThanOrEqual(1);
  } finally {
    // Neu geladen: Nach einem Fehlschlag steht vielleicht noch ein Menü offen
    await gehe(page, url);
    await kopfAktion(page, "Vorlage löschen");
    await bestaetigen(page, "Vorlage löschen");
    await page.waitForURL(/\/rechnungen\/wiederkehrend$/);
  }
});

test("Lastschrift ohne Mandat: Die Vorschau nennt denselben Grund wie der Lauf", async ({ page }) => {
  await neueVorlage(page, LAPTOP, "angeheftet");
  await kundeWaehlen(page);
  await expect(blatt(page)).toContainText("Wartung Mai 2099");
  await editorAbschnittOeffnen(page, "Zahlung");
  await pickOption(page.getByLabel("Zahlungsart", { exact: true }), "SEPA-Lastschrift");
  const meldung = blatt(page).getByRole("status").filter({ hasText: "Kein gültiges Lastschriftmandat" });
  await expect(meldung).toContainText("Die Vorschau ließ sich nicht erzeugen. Kein gültiges Lastschriftmandat für");
  await expect(meldung.getByRole("button", { name: "Erneut versuchen" })).toBeVisible();
});

test("Handy: Vorschau steht neben Speichern im Kopf und öffnet über die ganze Breite, ohne Überlauf", async ({ page }) => {
  // Ausgefüllt wird breit: Führt die Datenbank Artikel (status-anordnung.spec.ts legt nebenher einen an), öffnet am Handy
  // schon `fill` in die Bezeichnung das Blatt mit den Vorschlägen, und es läge über dem Vorschau-Knopf
  await neueVorlage(page, LAPTOP, "angeheftet");
  await page.setViewportSize(HANDY);
  const [vorschau, anlegen] = await Promise.all([
    vorschauKnopf(page).boundingBox(),
    page.getByRole("button", { name: "Vorlage anlegen", exact: true }).boundingBox(),
  ]);
  expect(vorschau!.y).toBe(anlegen!.y);
  expect(vorschau!.x).toBeLessThan(anlegen!.x);
  expect(Math.abs(vorschau!.width - anlegen!.width)).toBeLessThanOrEqual(1);
  await vorschauKnopf(page).click();
  await expect(blatt(page)).toContainText("Wartung Mai 2099");
  expect((await dialog(page).boundingBox())!.width).toBe(HANDY.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  expect(await axe(page)).toEqual([]);
});
