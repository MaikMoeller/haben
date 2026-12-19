import { expect, type Locator, type Page, test } from "@playwright/test";
import { textPdf } from "../src/server/modules/belege/test-text-pdf.ts";
import { SESSION } from "./daten.ts";
import { axeVerstoesse, belegLoeschen } from "./einrichtung.ts";
import { HANDY, LAPTOP } from "./kopfzeile.ts";
import { bilder, gehe, warteAufSeite } from "./warten.ts";

/** Vorschau eines Belegs in Haben statt in der PDF-Anzeige des Browsers (#2155), im Viewer aus @speicherstadt/pdf. Alle Daten sind erfunden. */

test.use({ storageState: SESSION, viewport: LAPTOP });
test.describe.configure({ mode: "serial" });

const RECHNUNG = "seiten-rechnung.pdf";
const LANG = "seiten-lang.pdf";
const KAPUTT = "seiten-kaputt.pdf";
const BON = "seiten-bon.png";
/** 40 × 100 Pixel, hochkant wie ein Kassenbon */
const BON_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAACgAAABkCAIAAAB7BuUtAAAAQklEQVR42u3NAQkAAAwDoPUv/ccYAy1gAsy7ErFYLBaLxWKxWCwWi8VisVgsFovFYrFYLBaLxWKxWCwWi8VisXgsfgpF91eMVij0AAAAAElFTkSuQmCC";

const DATEIEN: { name: string; mimeType: string; buffer: Buffer }[] = [
  { name: RECHNUNG, mimeType: "application/pdf", buffer: Buffer.from(textPdf(["Rechnung 4711\nSumme 119,00 EUR", "Zahlbar bis 14.12.2026"])) },
  // Mehr Seiten, als die Vorschau zeigt (SEITEN_HOECHSTENS)
  { name: LANG, mimeType: "application/pdf", buffer: Buffer.from(textPdf(Array.from({ length: 51 }, (_, i) => `Anlage ${i + 1}`))) },
  { name: KAPUTT, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 kaputt, seitenansicht") },
  { name: BON, mimeType: "image/png", buffer: Buffer.from(BON_PNG, "base64") },
];

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage({ storageState: SESSION });
  await gehe(page, "/belege");
  for (const datei of DATEIEN) {
    await page.locator("input[type=file][multiple]").setInputFiles([datei]);
    await expect(page.getByText(`${datei.name}: abgelegt.`)).toBeVisible();
  }
  await page.close();
});

test.afterAll(async ({ browser }) => {
  // Andere Tests zählen die Belege
  const page = await browser.newPage({ storageState: SESSION });
  for (const { name } of DATEIEN) {
    await oeffnen(page, name);
    const beleg = page.url();
    await belegLoeschen(page);
    await page.waitForURL((url) => url.href !== beleg);
  }
  await page.close();
});

/** Öffnet den Beleg aus der Liste und gibt die Adresse seiner Datei zurück */
async function oeffnen(page: Page, name: string): Promise<string> {
  await gehe(page, "/belege");
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  return `/api/beleg/${page.url().split("/").at(-1)}`;
}

const leiste = (von: Page | Locator) => von.getByRole("group", { name: "Ansicht", exact: true });
const seiten = (page: Page) => page.getByRole("region", { name: "Seitenansicht" });
/** Öffnet den Beleg im Blatt hinter „Vergrößern“ (neben dem Formular steht er angeheftet) */
async function vergroessern(page: Page): Promise<Locator> {
  await page.getByRole("region", { name: "Beleg", exact: true }).getByRole("button", { name: "Vergrößern" }).click();
  const blatt = page.getByRole("dialog", { name: "Beleg" });
  await expect(blatt).toBeVisible();
  return blatt;
}
/** Habens Teile der Leiste (`createToolbar`): Schalter der Fundstellen und „Öffnen“ */
const kopf = (von: Page | Locator) => leiste(von).locator(".beleg-ansicht-teil");
/** Die Seite, auf der die Ansicht steht, und wie viele es gibt */
async function stand(von: Page | Locator, seite: number, gesamt: number) {
  await expect(leiste(von).getByRole("textbox", { name: "Seite" })).toHaveValue(String(seite));
  await expect(leiste(von)).toContainText(`/ ${gesamt}`);
}
const geladen = (bild: Locator) => expect.poll(() => bild.evaluate((b: HTMLImageElement) => b.complete && b.naturalWidth)).toBeGreaterThan(0);
const groesse = async (element: Locator) => (await element.boundingBox())!;
/** Ob das Element den Fokus noch hat, nachdem der Browser neu gezeichnet hat: Erst dann nimmt er ihn einem gesperrten Knopf */
const hatFokus = (element: Locator) =>
  element.evaluate((el) => new Promise<boolean>((fertig) => requestAnimationFrame(() => requestAnimationFrame(() => fertig(document.activeElement === el)))));

/** Zieht mit der Maus von der linken Kante des ersten bis zur rechten Kante des zweiten Wortes */
async function markieren(page: Page, von: Locator, bis: Locator): Promise<string> {
  // Auf schon Markiertem zöge die Maus den Text, statt neu zu markieren
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  const start = await groesse(von);
  const ende = await groesse(bis);
  await page.mouse.move(start.x + 1, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(ende.x + ende.width - 1, ende.y + ende.height / 2, { steps: 8 });
  await page.mouse.up();
  return page.evaluate(() => document.getSelection()?.toString() ?? "");
}

test("PDF-Beleg: Seiten in Haben auch ohne PDF-Anzeige des Browsers, Text markieren und kopieren", async ({ page }) => {
  // Wie Chrome mit „PDFs herunterladen“; ein Rahmen mit dem PDF bliebe dort leer
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "pdfViewerEnabled", { get: () => false, configurable: true }));
  const datei = await oeffnen(page, RECHNUNG);
  await stand(page, 1, 2);
  await expect(page.locator("iframe")).toHaveCount(0);
  await geladen(seiten(page).getByRole("img", { name: "Seite 1" }));
  // Die Datei selbst lädt die Seite nicht; „Öffnen“ führt im eigenen Tab zum Original
  const original = kopf(page).getByRole("link", { name: "Öffnen" });
  await expect(original).toHaveAttribute("href", datei);
  await expect(original).toHaveAttribute("target", "_blank");
  // Neben dem Formular die kurze Leiste: Seiten, Zoom und Drehen, keine Suche und kein Drucken; nirgends ein Herunterladen,
  // das steht im Seitenkopf
  await expect(leiste(page).getByRole("button", { name: "Drehen" })).toBeVisible();
  await expect(leiste(page).getByRole("search")).toHaveCount(0);
  await expect(leiste(page).getByRole("link", { name: "Herunterladen" })).toHaveCount(0);
  await expect(leiste(page).getByRole("button", { name: "Drucken" })).toHaveCount(0);

  const wort = (text: string) => seiten(page).locator(".pdf-text-word").filter({ hasText: text }).first();
  await expect(wort("Rechnung")).toBeVisible();
  expect(await markieren(page, wort("Rechnung"), wort("4711"))).toBe("Rechnung 4711");
  // Strg+C kopiert, was markiert ist
  await page.evaluate(() => {
    document.addEventListener("copy", () => document.body.setAttribute("data-kopiert", document.getSelection()?.toString() ?? ""), { once: true });
  });
  await page.keyboard.press("ControlOrMeta+c");
  await expect(page.locator("body")).toHaveAttribute("data-kopiert", "Rechnung 4711");
  // Über zwei Zeilen: mit Zeilenumbruch wie auf der Seite
  expect((await markieren(page, wort("Rechnung"), wort("EUR"))).trim()).toBe("Rechnung 4711\nSumme 119,00 EUR");
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  expect(await axeVerstoesse(page)).toEqual([]);
});

test("PDF-Beleg: Zoom und Drehen ändern nur die Ansicht, die Leiste nennt die Seite", async ({ page }) => {
  const datei = await oeffnen(page, RECHNUNG);
  const blatt = seiten(page).locator(".pdf-viewer-page").first();
  await geladen(blatt.getByRole("img"));
  const breite = (await groesse(blatt)).width;

  await leiste(page).getByRole("button", { name: "Heranzoomen" }).click();
  await expect(leiste(page).getByRole("button", { name: /^125 %/ })).toBeVisible();
  expect((await groesse(blatt)).width).toBeCloseTo(breite * 1.25, 0);
  // Die Wörter liegen weiter auf ihrem Platz im Bild: „Rechnung“ beginnt 50 von 595 Punkt vom linken Rand
  const wort = await groesse(seiten(page).locator(".pdf-text-word").filter({ hasText: "Rechnung" }).first());
  const seite = await groesse(blatt);
  expect((wort.x - seite.x) / seite.width).toBeCloseTo(50 / 595, 2);
  await leiste(page)
    .getByRole("button", { name: /auf Breite einpassen/ })
    .click();
  expect((await groesse(blatt)).width).toBeCloseTo(breite, 0);
  // Mit der Tastatur bis ans Ende der Stufen: Der Knopf sperrt sich und behält den Fokus, sonst gälten die Kürzel der Seite
  const heraus = leiste(page).getByRole("button", { name: "Herauszoomen" });
  await heraus.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Enter");
  await expect(leiste(page).getByRole("button", { name: /^50 %/ })).toBeVisible();
  await expect(heraus).toBeDisabled();
  expect(await hatFokus(heraus)).toBe(true);
  const einpassen = leiste(page).getByRole("button", { name: /auf Breite einpassen/ });
  await einpassen.focus();
  await page.keyboard.press("Enter");
  await expect(einpassen).toHaveAccessibleName(/^100 %/);
  expect(await hatFokus(einpassen)).toBe(true);
  expect((await groesse(blatt)).width).toBeCloseTo(breite, 0);
  // Vom Anfang aus vergrößert bleibt der Kopf des Belegs stehen
  for (let i = 0; i < 3; i++) await leiste(page).getByRole("button", { name: "Heranzoomen" }).click();
  await expect(leiste(page).getByRole("button", { name: /^200 %/ })).toBeVisible();
  expect(await seiten(page).evaluate((bereich) => bereich.scrollTop)).toBe(0);
  await einpassen.click();

  // Hochkant wird quer, nach vier Vierteln steht die Seite wieder wie zuvor
  const hochkant = await groesse(blatt);
  expect(hochkant.height).toBeGreaterThan(hochkant.width);
  await leiste(page).getByRole("button", { name: "Drehen" }).click();
  const quer = await groesse(blatt);
  expect(quer.width / quer.height).toBeCloseTo(842 / 595, 1);
  for (let i = 0; i < 3; i++) await leiste(page).getByRole("button", { name: "Drehen" }).click();
  expect((await groesse(blatt)).height).toBeCloseTo(hochkant.height, 0);
  // Das Original bleibt, wie es hochgeladen wurde
  const original = await page.request.get(datei);
  expect(Buffer.compare(await original.body(), DATEIEN[0]!.buffer)).toBe(0);

  await seiten(page).evaluate((bereich) => bereich.scrollTo(0, bereich.scrollHeight));
  await stand(page, 2, 2);
});

test("PDF-Beleg im Blatt: Drucken und die Suche, die Text auf allen Seiten findet", async ({ page }) => {
  await oeffnen(page, RECHNUNG);
  const blatt = await vergroessern(page);
  const flaeche = blatt.getByRole("region", { name: "Seitenansicht" });
  await geladen(flaeche.getByRole("img", { name: "Seite 1" }));
  // Herunterladen steht im Seitenkopf (Menü ⋯), nicht noch einmal im Viewer
  await expect(leiste(blatt).getByRole("button", { name: "Drucken" })).toBeVisible();
  await expect(leiste(blatt).getByRole("link", { name: "Herunterladen" })).toHaveCount(0);
  const suche = leiste(blatt).getByRole("search");
  const feld = suche.getByRole("searchbox", { name: "Im Beleg suchen" });
  // Auf der zweiten Seite: Der Server sucht im ganzen PDF (/api/belegsuche), die Ansicht springt dorthin
  await feld.fill("zahlbar");
  await feld.press("Enter");
  await expect(suche.getByRole("status")).toHaveText("1 von 1");
  await stand(blatt, 2, 2);
  await expect(flaeche.locator('[data-page="2"] .pdf-highlight-current')).toBeInViewport();
  await feld.fill("nicht im Beleg");
  await feld.press("Enter");
  await expect(suche.getByRole("status")).toHaveText("Nichts gefunden");
  await expect(flaeche.locator(".pdf-highlight")).toHaveCount(0);
});

test("Vergrößerter Beleg: Pfeiltaste und Wischen rollen ihn, statt den Beleg zu wechseln", async ({ page }) => {
  await oeffnen(page, RECHNUNG);
  const beleg = page.url();
  await geladen(seiten(page).getByRole("img", { name: "Seite 1" }));
  // In die Richtung, in der es einen Beleg gibt: Dorthin wechselten Taste und Wischen sonst
  const weiter = await page.getByRole("button", { name: /Nächster/ }).isEnabled();
  const taste = weiter ? "ArrowRight" : "ArrowLeft";
  const wischen = (dx: number) =>
    seiten(page)
      .locator(".pdf-viewer-page")
      .first()
      .evaluate((el, dx) => {
        const punkt = (x: number) => new Touch({ identifier: 1, target: el, clientX: x, clientY: 200 });
        el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [punkt(300)] }));
        el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [punkt(300 + dx)] }));
      }, dx);

  for (let i = 0; i < 3; i++) await leiste(page).getByRole("button", { name: "Heranzoomen" }).click();
  await expect(leiste(page).getByRole("button", { name: /^200 %/ })).toBeVisible();
  const links = () => seiten(page).evaluate((bereich) => bereich.scrollLeft);
  const vorher = await links();
  await seiten(page).focus();
  await page.keyboard.press(taste);
  await expect.poll(links).not.toBe(vorher);
  await wischen(weiter ? -150 : 150);
  // Der Wechsel käme mit dem Wischen; danach steht derselbe Beleg mit seinem Zoom da
  await bilder(page);
  expect(page.url()).toBe(beleg);
  await expect(leiste(page).getByRole("button", { name: /^200 %/ })).toBeVisible();

  // Auf Breite eingepasst rollt nichts quer: Die Pfeiltaste wechselt wie überall auf der Seite den Beleg
  await leiste(page)
    .getByRole("button", { name: /auf Breite einpassen/ })
    .click();
  await seiten(page).focus();
  await page.keyboard.press(taste);
  await page.waitForURL((url) => url.href !== beleg);
});

test("PDF-Beleg mit vielen Seiten: höchstens 50 in der Vorschau, geladen wird, was in die Nähe kommt", async ({ page }) => {
  const datei = await oeffnen(page, LANG);
  // Der Viewer zählt die Seiten, die er zeigt; wie viele die Datei hat, sagt der Hinweis darunter
  await stand(page, 1, 50);
  await expect(seiten(page).locator(".pdf-viewer-page")).toHaveCount(50);
  await geladen(seiten(page).getByRole("img", { name: "Seite 1", exact: true }));
  expect(await seiten(page).getByRole("img").count()).toBeLessThan(8);
  const hinweis = page.locator(".beleg-ansicht-mehr");
  await expect(hinweis).toContainText("Die Vorschau zeigt die ersten 50 von 51 Seiten.");
  await expect(hinweis.getByRole("link", { name: "Ganze Datei öffnen" })).toHaveAttribute("href", datei);

  await seiten(page).evaluate((bereich) => bereich.scrollTo(0, bereich.scrollHeight));
  await geladen(seiten(page).getByRole("img", { name: "Seite 50" }));
  await stand(page, 50, 50);

  // Ein Zoomschritt lädt nur neu, was in der Nähe liegt: Seite 1 ist weit weg und behält ihre Bildbreite
  const bildbreite = (nr: number) =>
    seiten(page)
      .getByRole("img", { name: `Seite ${nr}`, exact: true })
      .getAttribute("sizes");
  const fern = await bildbreite(1);
  const nah = await bildbreite(50);
  await leiste(page).getByRole("button", { name: "Heranzoomen" }).click();
  await expect.poll(() => bildbreite(50)).not.toBe(nah);
  expect(await bildbreite(1)).toBe(fern);
});

test("Beschädigtes PDF: Meldung am Beleg statt eines leeren Rahmens", async ({ page }) => {
  const datei = await oeffnen(page, KAPUTT);
  const beleg = page.getByRole("region", { name: "Beleg" });
  await expect(beleg.getByRole("alert")).toContainText("Die Datei lässt sich nicht als PDF lesen. Sie ist beschädigt oder kein PDF.");
  // Ein neuer Versuch hilft nicht; die Datei selbst gibt es im eigenen Tab und auf der Karte zum Herunterladen, in der
  // Leiste bleibt Herunterladen weg (Seitenkopf)
  await expect(beleg.getByRole("button", { name: "Erneut versuchen" })).toHaveCount(0);
  await expect(beleg.getByRole("alert").getByRole("link", { name: "Datei herunterladen" })).toHaveAttribute("href", new RegExp(`${datei}\\?download$`));
  await expect(leiste(page).getByRole("link", { name: "Herunterladen" })).toHaveCount(0);
  await expect(kopf(beleg).getByRole("link", { name: "Öffnen" })).toHaveAttribute("href", datei);
  await expect(page.locator("iframe")).toHaveCount(0);
  // Ohne Seiten hat die Leiste nichts zu tun
  await expect(leiste(page).getByRole("textbox", { name: "Seite" })).toHaveCount(0);
  await expect(leiste(page).getByRole("button", { name: "Heranzoomen" })).toHaveCount(0);
  expect(await axeVerstoesse(page)).toEqual([]);
});

test("Eine abgelehnte PDF-Seite lässt sich im offenen Beleg erneut laden", async ({ page }) => {
  const ersteSeite = /\/api\/belegseite\/[^/]+\/1\?/;
  await page.route(ersteSeite, (route) => route.fulfill({ status: 429, headers: { "Cache-Control": "no-store" } }));
  let textAbgelehnt = false;
  await page.route(/_serverFn/, async (route) => {
    const antwort = await route.fetch();
    const inhalt = await antwort.text();
    if (!textAbgelehnt && inhalt.includes('"lines"') && inhalt.includes("Rechnung")) {
      textAbgelehnt = true;
      return route.fulfill({ json: { result: "ausgelastet" } });
    }
    return route.fulfill({ response: antwort });
  });
  await oeffnen(page, RECHNUNG);
  const blatt = seiten(page).locator('[data-page="1"]');
  await expect(blatt).toContainText("Seite 1 lässt sich nicht darstellen.");
  await page.unroute(ersteSeite);
  await blatt.getByRole("button", { name: "Erneut versuchen" }).click();
  await geladen(blatt.getByRole("img", { name: "Seite 1" }));
  await expect(blatt.locator(".pdf-text-word").filter({ hasText: "Rechnung" })).toBeVisible();
  expect(textAbgelehnt).toBe(true);
});

test("Ausgelastete Vorschau: Der Text der Seite kommt ohne Klick nach", async ({ page }) => {
  // Die ersten beiden Antworten mit dem Text der Seite melden Auslastung, das Bild kommt gleich
  let abgelehnt = 0;
  await page.route(/_serverFn/, async (route) => {
    const antwort = await route.fetch();
    const inhalt = await antwort.text();
    if (abgelehnt >= 2 || !inhalt.includes('"lines"') || !inhalt.includes("Rechnung")) return route.fulfill({ response: antwort });
    abgelehnt += 1;
    return route.fulfill({ json: { result: "ausgelastet" } });
  });
  await oeffnen(page, RECHNUNG);
  const blatt = seiten(page).locator('[data-page="1"]');
  await geladen(blatt.getByRole("img", { name: "Seite 1" }));
  await expect(blatt.locator(".pdf-text-word").filter({ hasText: "Rechnung" })).toBeVisible();
  expect(abgelehnt).toBe(2);
});

test("Störung beim Laden: „Erneut versuchen“ zeigt die Seiten, und die Bildbreite folgt danach weiter dem Fenster", async ({ page }) => {
  // Die erste Antwort mit den Seitenangaben scheitert, wie bei einem abgebrochenen Prozess
  let gestoert = false;
  await page.route(/_serverFn/, async (route) => {
    const antwort = await route.fetch();
    if (gestoert || !(await antwort.text()).includes("groessen")) return route.fulfill({ response: antwort });
    gestoert = true;
    return route.fulfill({ status: 500, body: "" });
  });
  const datei = await oeffnen(page, RECHNUNG);
  const beleg = page.getByRole("region", { name: "Beleg" });
  await expect(beleg.getByRole("alert")).toContainText("Die Vorschau ließ sich nicht erzeugen.");
  // Neben der Karte bleibt der Weg zur Datei
  await expect(kopf(beleg).getByRole("link", { name: "Öffnen" })).toHaveAttribute("href", datei);
  await beleg.getByRole("button", { name: "Erneut versuchen" }).click();
  const bild = seiten(page).getByRole("img", { name: "Seite 1" });
  await geladen(bild);
  // Der Knopf ist weg; der Fokus steht in der Ansicht und nicht auf der Seite, wo Esc zur Liste führte
  await expect(seiten(page)).toBeFocused();
  // Nach der Karte steht ein neuer Rollbereich im Dokument; gemessen wird er, nicht der alte
  const breite = async () => Number.parseInt((await bild.getAttribute("sizes")) ?? "", 10);
  const vorher = await breite();
  expect(vorher).toBeGreaterThan(0);
  await page.setViewportSize({ width: LAPTOP.width + 300, height: LAPTOP.height });
  await expect.poll(breite).toBeGreaterThan(vorher);
});

test("Störung auch beim zweiten Versuch: Der Fokus bleibt in der Ansicht, nicht auf der Seite", async ({ page }) => {
  // Die ersten beiden Antworten mit den Seitenangaben scheitern, wie bei einem Prozess, der nicht startet
  let gestoert = 0;
  await page.route(/_serverFn/, async (route) => {
    const antwort = await route.fetch();
    if (gestoert >= 2 || !(await antwort.text()).includes("groessen")) return route.fulfill({ response: antwort });
    gestoert += 1;
    return route.fulfill({ status: 500, body: "" });
  });
  await oeffnen(page, RECHNUNG);
  const erneut = page.getByRole("region", { name: "Beleg" }).getByRole("button", { name: "Erneut versuchen" });
  await erneut.focus();
  await page.keyboard.press("Enter");
  // Mit dem Versuch geht der Knopf; der Fokus steht in der Ansicht und bleibt dort, auch mit der zweiten Störung
  await expect.poll(() => gestoert).toBe(2);
  await expect(erneut).toBeVisible();
  await expect(seiten(page)).toBeFocused();
  // Mit der Tastatur weiter: Tab führt aus der Ansicht auf den Knopf, der dritte Versuch gelingt
  await page.keyboard.press("Tab");
  await expect(erneut).toBeFocused();
  await page.keyboard.press("Enter");
  await geladen(seiten(page).getByRole("img", { name: "Seite 1" }));
  await expect(seiten(page)).toBeFocused();
});

test("Bildbeleg: dasselbe Blatt mit Zoom und Drehen, als Dokument mit einer Seite", async ({ page }) => {
  const datei = await oeffnen(page, BON);
  const bild = seiten(page).getByRole("img", { name: `Beleg ${BON}` });
  await geladen(bild);
  await expect(bild).toHaveAttribute("src", datei);
  // Eine Seite: kein Feld für die Seite und keine Pfeile
  await expect(leiste(page).getByRole("textbox", { name: "Seite" })).toHaveCount(0);
  await expect(leiste(page).getByRole("button", { name: "Nächste Seite" })).toHaveCount(0);
  await expect(kopf(page).getByRole("link", { name: "Öffnen" })).toHaveAttribute("href", datei);
  // Ein Bild hat keinen Text: auch im Blatt keine Suche, aber Drucken
  const ganz = await vergroessern(page);
  await expect(leiste(ganz).getByRole("button", { name: "Drucken" })).toBeVisible();
  await expect(leiste(ganz).getByRole("search")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(ganz).toBeHidden();

  const blatt = seiten(page).locator(".pdf-viewer-page");
  const hochkant = await groesse(blatt);
  expect(hochkant.width / hochkant.height).toBeCloseTo(40 / 100, 1);
  await leiste(page).getByRole("button", { name: "Drehen" }).click();
  const quer = await groesse(blatt);
  expect(quer.width / quer.height).toBeCloseTo(100 / 40, 1);
  await leiste(page).getByRole("button", { name: "Heranzoomen" }).click();
  expect((await groesse(blatt)).width).toBeCloseTo(quer.width * 1.25, 0);
});

test("Beleg mit einer Seite neben dem Formular: Leiste und „Öffnen“ in einer Zeile, auch in der Spalte von 300 px", async ({ page }) => {
  try {
    const datei = await oeffnen(page, BON);
    await geladen(seiten(page).getByRole("img", { name: `Beleg ${BON}` }));
    // Kein eigener Kopf mehr: „Öffnen“ steht am Ende der Leiste, rechts neben Zoom und Drehen
    await expect(page.locator(".beleg-ansicht-kopf")).toHaveCount(0);
    // Ein Bild hat keine Wahl „Wort übernehmen in“: keine leere Zeile unter der Leiste
    await expect(page.locator(".beleg-ansicht-wahl")).toHaveCount(0);
    await expect(kopf(page).getByRole("link", { name: "Öffnen" })).toHaveAttribute("href", datei);
    expect(await zeilen(page)).toBe(1);
    expect(await ueberstand(page)).toBe(0);
    // Spalte 300 px: „Öffnen“ nur als Symbol, mit Namen; weiter eine Zeile
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(kopf(page).getByRole("link", { name: "Öffnen" })).toHaveClass(/btn-icon/);
    await expect.poll(() => zeilen(page)).toBe(1);
    expect(await ueberstand(page)).toBe(0);
  } finally {
    await page.setViewportSize(LAPTOP);
  }
});

test("Handy: Der Beleg öffnet als Blatt von unten, auch ein PDF", async ({ page }) => {
  await page.setViewportSize(HANDY);
  const datei = await oeffnen(page, RECHNUNG);
  await page.locator(".action-bar").getByRole("button", { name: "Beleg" }).click();
  // Ein Knopf, kein Link in einen eigenen Tab (#2155)
  await expect(page.locator(".action-bar").getByRole("link", { name: "Beleg" })).toHaveCount(0);
  const blatt = page.getByRole("dialog", { name: "Beleg" });
  await expect(blatt).toBeVisible();
  await geladen(blatt.getByRole("img", { name: "Seite 1" }));
  await stand(blatt, 1, 2);
  // Am Handy die ganze Leiste, schmal angeordnet, in einer Zeile: vorn Seite, Zoom und die Suche als Lupe; was nicht
  // passt, steht hinter „Mehr“ am Ende, nie in einer Zeile für sich
  await expect(leiste(blatt)).toHaveAttribute("data-narrow", "");
  await expect.poll(() => zeilen(blatt)).toBe(1);
  await expect(leiste(blatt).getByRole("button", { name: "Im Beleg suchen" })).toBeVisible();
  await expect(leiste(blatt).getByRole("button", { name: "Herauszoomen" })).toBeVisible();
  const mehr = leiste(blatt).getByRole("button", { name: "Mehr", exact: true });
  const tafel = leiste(blatt).getByRole("group", { name: "Mehr", exact: true });
  await expect(tafel).toBeHidden();
  await mehr.click();
  await expect(mehr).toHaveAttribute("aria-expanded", "true");
  await expect(tafel).toBeVisible();
  // Was darin steht, tut, was es soll: „Öffnen“ zeigt das Original im eigenen Tab
  // Der neue Tab fragt die Datei an; ob er das PDF zeigt oder herunterlädt, entscheidet der Browser, nicht Haben
  const [tab, anfrage] = await Promise.all([
    page.waitForEvent("popup"),
    page.context().waitForEvent("request", (r) => new URL(r.url()).pathname === datei),
    tafel.getByRole("link", { name: "Öffnen" }).click(),
  ]);
  // Eine Navigation, kein Nachladen der Seite: Der Tab selbst holt die Datei (frame() gibt es dafür im neuen Tab noch nicht)
  expect(anfrage.isNavigationRequest()).toBe(true);
  await tab.close();
  // Am kleinen Telefon (320 px) gehen auch Drehen und Drucken dahinter; Drucken öffnet von dort den Druckdialog (abgefangen)
  try {
    await page.setViewportSize({ width: 320, height: HANDY.height });
    await expect.poll(() => zeilen(blatt)).toBe(1);
    if (!(await tafel.isVisible())) await mehr.click();
    await page.evaluate(() => {
      window.print = () => document.body.setAttribute("data-gedruckt", "");
    });
    await tafel.getByRole("button", { name: "Drucken" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-gedruckt", "");
  } finally {
    await page.setViewportSize(HANDY);
  }
  // Hereingefahren steht das Blatt unten am Rand und füllt die Breite
  await expect.poll(async () => Math.round((await groesse(blatt)).y + (await groesse(blatt)).height)).toBe(HANDY.height);
  expect(Math.round((await groesse(blatt)).width)).toBe(HANDY.width);
  expect(await axeVerstoesse(page)).toEqual([]);
});

/** Ob ein Text zu sehen ist; ausgeblendet bleibt er nur als Name stehen (1 × 1 px) */
const zuSehen = (text: Locator) => text.evaluate((el) => el.getBoundingClientRect().width > 1);

/** In wie vielen Zeilen die Teile der Leiste stehen (gemessen an ihrer Mitte: Ein leerer Platzhalter ist niedriger) */
const zeilen = (von: Page | Locator) =>
  leiste(von).evaluate(
    (el) =>
      new Set(
        [...el.children]
          // Die Tafel hinter „Mehr“ klappt unter der Leiste auf, sie ist keine Zeile
          .filter((teil) => teil.getClientRects().length > 0 && getComputedStyle(teil).position !== "absolute")
          .map((teil) => {
            const r = teil.getBoundingClientRect();
            return Math.round(r.top + r.height / 2);
          }),
      ).size,
  );
/** Wie weit Knöpfe und Felder der Leiste über die Ansicht hinausragen, in Pixeln (0: alles darin) */
const ueberstand = (von: Page | Locator) =>
  leiste(von).evaluate((el) => {
    const rahmen = el.closest(".beleg-ansicht")!.getBoundingClientRect();
    const teile = [...el.querySelectorAll<HTMLElement>("button, input, a")].filter((teil) => teil.offsetParent !== null);
    return Math.max(0, ...teile.map((teil) => Math.ceil(teil.getBoundingClientRect().right - rahmen.right)), el.scrollWidth - el.clientWidth);
  });

for (const touch of [false, true]) {
  test.describe(touch ? "Mit Touch" : "Ohne Touch", () => {
    test.use({ hasTouch: touch });

    test("Die schmale Leiste bleibt einzeilig, wenn nach dem Speichern die erste Fundstelle hinzukommt", async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      const datei = await oeffnen(page, RECHNUNG);
      await stand(page, 1, 2);
      const auge = leiste(page).getByRole("button", { name: "Fundstellen zeigen" });
      const mehr = leiste(page).getByRole("button", { name: "Mehr", exact: true });
      await expect(auge).toBeHidden();
      await expect(mehr).toBeHidden();
      const breite = (await groesse(leiste(page))).width;
      expect(breite).toBeLessThanOrEqual(300);
      try {
        await nummer(page, "4711");
        await expect(auge).toBeVisible();
        expect((await groesse(leiste(page))).width).toBe(breite);
        await expect.poll(() => ueberstand(page)).toBe(0);
        expect(await zeilen(page)).toBe(1);
        const link = leiste(page).getByRole("link", { name: "Öffnen" });
        if (touch) {
          await expect(mehr).toBeVisible();
          await expect(link).toBeHidden();
          await mehr.click();
        } else {
          await expect(mehr).toBeHidden();
        }
        await expect(link).toBeVisible();
        await expect(link).toHaveAttribute("href", datei);
      } finally {
        await nummer(page, "");
      }
      await expect(auge).toBeHidden();
      await expect(mehr).toBeHidden();
      await expect.poll(() => ueberstand(page)).toBe(0);
    });
  });
}

test("Beleg neben dem Formular: Der Kopf kürzt seine Texte, die kurze Leiste passt in jede Breite der Spalte (#3008)", async ({ page }) => {
  try {
    await page.setViewportSize({ width: 1920, height: 900 });
    await oeffnen(page, RECHNUNG);
    const spalte = page.getByRole("region", { name: "Beleg", exact: true });
    const vergroessern = spalte.getByRole("button", { name: "Vergrößern" });
    await stand(page, 1, 2);
    // Mit einer Fundstelle steht auch das Auge in der Leiste, wie bei jedem ausgelesenen Beleg
    await nummer(page, "4711");
    await expect(leiste(spalte).getByRole("button", { name: "Fundstellen zeigen" })).toBeVisible();
    // Breite Spalte (rund 610 px): alle Texte, die Leiste in einer Zeile, breit angeordnet (sie misst sich selbst)
    await expect.poll(() => zuSehen(vergroessern.locator(".preview-pane-label"))).toBe(true);
    expect(await ueberstand(page)).toBe(0);
    await expect.poll(() => zeilen(page)).toBe(1);
    await expect(leiste(spalte)).not.toHaveAttribute("data-narrow");
    // Spalte schmaler als 480 px: im Kopf nur die Symbole, die Leiste schmal angeordnet
    await page.setViewportSize(LAPTOP);
    await expect.poll(() => zuSehen(vergroessern.locator(".preview-pane-label"))).toBe(false);
    await expect(leiste(spalte)).toHaveAttribute("data-narrow", "");
    await expect(vergroessern).toBeVisible();
    expect(await ueberstand(page)).toBe(0);
    // Spalte 300 px: „1 / 2“, Auge, Zoom, Drehen und „Öffnen“ in einer Zeile wie auf der alten Leiste, nichts ragt hinaus
    // und nichts geht hinter „Mehr“
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(() => ueberstand(page)).toBe(0);
    await expect.poll(() => zeilen(page)).toBe(1);
    await expect(leiste(page).getByRole("button", { name: "Fundstellen zeigen" })).toBeVisible();
    await expect(kopf(page).getByRole("link", { name: "Öffnen" })).toBeVisible();
    await expect(leiste(page).getByRole("button", { name: "Drehen" })).toBeVisible();
    await expect(leiste(page).getByRole("button", { name: "Mehr", exact: true })).toBeHidden();
    // Im großen Blatt die ganze Leiste, breit angeordnet
    await vergroessern.click();
    const blatt = page.getByRole("dialog", { name: "Beleg" });
    await expect(leiste(blatt)).toBeVisible();
    await expect(leiste(blatt)).not.toHaveAttribute("data-narrow");
    await page.keyboard.press("Escape");
    await expect(blatt).toBeHidden();
  } finally {
    await page.setViewportSize(LAPTOP);
    // Andere Tests sehen den Beleg ohne Fundstellen
    await nummer(page, "");
  }
});

/** Trägt die Rechnungsnummer ein und speichert: Danach sucht der Server die Fundstellen neu */
async function nummer(page: Page, wert: string) {
  await page.getByRole("textbox", { name: "Rechnungsnummer" }).fill(wert);
  const speichern = page.locator(".page-head").getByRole("button", { name: "Speichern", exact: true });
  await speichern.click();
  await expect(speichern).toBeDisabled();
}

test("Belegdaten: Lieferant und Nummer nebeneinander, neben dem Beleg in schmaler Karte und am Handy untereinander (#3008)", async ({ page, browser }) => {
  const versatz = async (von: Page) => {
    const [lieferant, nummer] = await Promise.all([groesse(von.locator(".bd-lieferant")), groesse(von.locator(".bd-nummer"))]);
    return Math.round(nummer.y - lieferant.y);
  };
  await oeffnen(page, RECHNUNG);
  try {
    // Beleg angeheftet, die Karte ist breiter als 520 px
    await expect(page.locator(".belegdaten-grid")).toHaveAttribute("data-breite", "breit");
    await expect.poll(() => versatz(page)).toBe(0);
    // Breites Fenster, aber neben dem Beleg (300 px) ist die Karte schmaler als 520 px
    await page.setViewportSize({ width: 1180, height: 800 });
    await expect.poll(() => versatz(page)).toBeGreaterThan(0);
    // Ausgeblendet hat sie wieder Platz
    await page.getByRole("region", { name: "Beleg", exact: true }).getByRole("button", { name: "Ausblenden" }).click();
    await expect.poll(() => versatz(page)).toBe(0);
    await page.setViewportSize(HANDY);
    await expect.poll(() => versatz(page)).toBeGreaterThan(0);
  } finally {
    await page.setViewportSize(LAPTOP);
  }
  // Vom Server, vor der Hydrierung, richtet sich das Raster nach dem Fenster: am Handy gleich untereinander
  const storageState = await page.context().storageState();
  for (const [viewport, nebeneinander] of [
    [HANDY, false],
    [LAPTOP, true],
  ] as const) {
    const ohneSkript = await browser.newContext({ storageState, javaScriptEnabled: false, viewport });
    try {
      const seite = await ohneSkript.newPage();
      await seite.goto(page.url());
      await expect(seite.locator(".belegdaten-grid")).not.toHaveAttribute("data-breite");
      expect((await versatz(seite)) === 0).toBe(nebeneinander);
    } finally {
      await ohneSkript.close();
    }
  }
});

/**
 * Überstand der Leiste in den ersten sechs Bildern, sobald `selektor` im Dokument steht: Im noch geschlossenen Dialog mäße
 * die Ansicht 0, und bis zur nächsten Messung ragte die Leiste hinaus (#3008)
 */
async function ueberstandBeimOeffnen(page: Page, selektor: string, aufmachen: () => Promise<void>): Promise<number[]> {
  await page.evaluate((selektor) => {
    const proben: number[] = [];
    Object.assign(window, { proben });
    const messen = () => {
      const leiste = document.querySelector<HTMLElement>(selektor);
      if (leiste) {
        const rahmen = leiste.closest(".beleg-ansicht")!.getBoundingClientRect();
        const teile = [...leiste.querySelectorAll<HTMLElement>("button, input, a")].filter((teil) => teil.offsetParent !== null);
        proben.push(Math.max(0, ...teile.map((teil) => Math.ceil(teil.getBoundingClientRect().right - rahmen.right))));
      }
      if (proben.length < 6) requestAnimationFrame(messen);
    };
    requestAnimationFrame(messen);
  }, selektor);
  await aufmachen();
  const proben = () => page.evaluate(() => (window as unknown as { proben: number[] }).proben);
  await expect.poll(async () => (await proben()).length).toBe(6);
  return proben();
}

test("Handy: Die Leiste im Blatt passt ab dem ersten Bild hinein (#3008)", async ({ page }) => {
  await page.setViewportSize(HANDY);
  await oeffnen(page, RECHNUNG);
  const blatt = page.locator(".action-bar").getByRole("button", { name: "Beleg" });
  const proben = await ueberstandBeimOeffnen(page, "dialog .pdf-viewer-toolbar", () => blatt.click());
  expect(proben.filter((wert) => wert > 0)).toEqual([]);
});

test("Fenster der Belegliste: Die Leiste passt ab dem ersten Bild hinein, wo der Beleg schmaler als 400 px steht (#3008)", async ({ page }) => {
  // Im Fenster steht der Beleg links in einer Spalte von rund 370 px
  await page.setViewportSize({ width: 800, height: 900 });
  await gehe(page, "/belege");
  const vorschau = page.getByRole("button", { name: `Vorschau von ${RECHNUNG}, ${RECHNUNG}` });
  const proben = await ueberstandBeimOeffnen(page, "dialog .dokument-fenster .pdf-viewer-toolbar", () => vorschau.click());
  expect(proben.filter((wert) => wert > 0)).toEqual([]);
});
