import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { testClient } from "../src/server/test-db-client.ts";
import { abzugEinspielen } from "./abzug.ts";
import { blattFertig, bruttoFeld, kategorieFeld, positionBlatt, positionHinzufuegen, positionOeffnen, positionsKarte } from "./beleg-positionen.ts";
import { receiptJpeg } from "./belegbild.ts";
import { day } from "./daten.ts";
import { betragFeld, satzFeld as dauerSatz, kopfAktion, nachweisWaehlen, satzWaehlen } from "./dauerbeleg.ts";
import { type Durchlauf, databaseUrlFuer } from "./durchlaeufe.ts";
import { belegLoeschen, bestaetigen, durchlaufSeite, ohneAxeVerstoesse, trefferliste, ueberSchnellsuche } from "./einrichtung.ts";
import { eingabeNachAktion, fokusNachFehlschlag, kurzNacheinanderSpeichern } from "./felder-sperre.ts";
import { kategorieName, waehleKategorie } from "./kategorie.ts";
import { kombinationen } from "./nacht.ts";
import { optionList } from "./pick-option.ts";
import { gehe, mitServerAufrufen, warteAufHydrierung } from "./warten.ts";

/**
 * Abschnitt von belege-steuern (#1742) mit eigenem Server und eigener Datenbank, abgespalten aus belege-steuern-belege,
 * damit beide auch auf langsamen Runnern unter 240 s bleiben (e2e/dauern.ts): Kategorie am Beleg wählen, Privatanteil nach
 * Vorgabe und nach Fläche, Dauerbelege anlegen, speichern, pausieren und beenden. Beginnt mit dem Abzug nach Einrichtung und
 * Steuerdaten in belege-steuern.spec.ts (e2e/abzug.ts).
 */

const DURCHLAUF = "belege-steuern-kategorien" satisfies Durchlauf;

test.describe.configure({ mode: "serial" });

let page: Page;
let pageErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser, await abzugEinspielen("belege-steuern", DURCHLAUF)));
});

test.afterAll(async () => {
  await page.context().close();
});

const go = (path: string) => gehe(page, path);

test("Beleg prüfen: Kategorie per Suche wählen, auch ohne Umlaute, mit Tastatur und ohne Treffer", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "kategoriesuche.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Funknetz Mobil GmbH") }]);
  await expect(page.getByText("kategoriesuche.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /kategoriesuche\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const kategorie = page.getByLabel("Kategorie");
  // Ein Klick zeigt die ganze Liste, Tippen grenzt sie ein; „burobedarf“ findet auch „Bürobedarf“
  await kategorie.click();
  await expect(trefferliste(page).getByRole("option")).not.toHaveCount(1);
  await kategorie.fill("burobedarf");
  // Der Treffer nennt neben dem Namen die Gruppe (#1253)
  await expect(trefferliste(page).getByRole("option")).toHaveText([/^Bürobedarf \([0-9]{4}\)\s*Büro und IT$/]);
  await kategorie.press("Enter");
  await expect(kategorie).toHaveValue(kategorieName("buero"));
  // Pfeiltasten bewegen durch die Treffer, Enter übernimmt den markierten (der erste ist vorgewählt)
  await kategorie.fill("kfz");
  await kategorie.press("ArrowDown");
  await kategorie.press("Enter");
  await expect(kategorie).toHaveValue(kategorieName("kfzReparatur"));
  // Escape schließt die Liste; wer dann weitergeht, behält die bisherige Kategorie
  await kategorie.fill("hosting");
  await expect(trefferliste(page)).toBeVisible();
  await kategorie.press("Escape");
  await expect(trefferliste(page)).toBeHidden();
  await page.keyboard.press("Tab");
  await expect(kategorie).toHaveValue(kategorieName("kfzReparatur"));
  // Tab übernimmt den ersten Treffer, wie bei Kontakt und Artikel
  await kategorie.fill("telefon");
  await kategorie.press("Tab");
  await expect(kategorie).toHaveValue(kategorieName("telefon"));
  // Stichwörter, die nicht im Namen stehen („Karton“, „Eingangsfracht“, „Einfuhrzoll“, „Müll“), prüft CategoryCombobox.test.ts
  // Mehrere Wörter in beliebiger Reihenfolge, gewählt per Klick
  await kategorie.fill("leasing kfz");
  await trefferliste(page).getByRole("option", { name: "Kfz: Leasing" }).click();
  await expect(kategorie).toHaveValue(kategorieName("kfzLeasing"));
  // Ohne Treffer sagt die Liste es; wer die Eingabe stehen lässt, behält die bisherige Kategorie
  await kategorie.fill("xyz");
  await expect(page.getByText("Keine Treffer")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(kategorie).toHaveValue(kategorieName("kfzLeasing"));
  // Ein geleertes Feld nimmt die Kategorie weg
  await kategorie.fill("");
  await page.keyboard.press("Tab");
  await expect(kategorie).toHaveValue("");
  // Der Beleg gehört nur diesem Test
  await belegLoeschen(page);
  await page.waitForURL(/\/belege(\?.*)?$/);
});

/**
 * Tab im Feld, und ob schon im Moment, in dem das nächste Feld den Fokus bekommt, eine Fehlermeldung in der Karte steht. Sie
 * kommt erst nach dem Fokuswechsel (DESIGN.md, Felder), damit der Screenreader sie nicht am verlassenen Feld vorliest.
 */
async function meldungBeimFokuswechsel(page: Page, feld: Locator) {
  await page.evaluate(() => {
    Object.assign(window, {
      meldungBeimFokus: new Promise<boolean>((fertig) => {
        document.addEventListener("focusin", () => fertig(document.querySelector(".positionen-karte .field-error") !== null), { once: true });
      }),
    });
  });
  await feld.press("Tab");
  return page.evaluate(() => (window as unknown as { meldungBeimFokus: Promise<boolean> }).meldungBeimFokus);
}

test("Beleg prüfen: Die Wahl der Kategorie schlägt die Privatanteil-Vorgabe vor, „Position hinzufügen“ übernimmt sie (#2274)", async ({ browser }) => {
  const vorgabe = async (anteil: string) => {
    await go("/einstellungen");
    const firma = page.getByRole("form", { name: "Firmendaten" });
    // Der Abschnitt ist nach dem Laden zu (#1253)
    await firma.getByRole("heading", { name: "Privatanteile", exact: true }).click();
    await firma.getByLabel("Privatanteil Telefon in %").fill(anteil);
    await mitServerAufrufen(page, () => firma.getByRole("button", { name: "Speichern" }).click());
    await expect(page.getByText("Firmendaten gespeichert.")).toBeVisible();
  };
  await vorgabe("20");
  try {
    await go("/belege");
    await page
      .locator("input[type=file][multiple]")
      .setInputFiles([{ name: "privatanteil.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Funknetz Mobil GmbH") }]);
    await expect(page.getByText("privatanteil.jpg: abgelegt.")).toBeVisible();
    await page
      .getByRole("link", { name: /privatanteil\.jpg/ })
      .first()
      .click();
    await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
    await page.locator("#beleg-form").waitFor();
    const karte = positionsKarte(page);
    const kategorie = kategorieFeld(page);
    const vorschlag = karte.getByRole("group", { name: /^Vorschlag Privatanteil/ });
    const privat = karte.getByLabel("Prozent privat Position 1", { exact: true });
    // Bürobedarf hat keine Vorgabe, Telefon eine: Haben schlägt sie vor, eingetragen ist sie damit noch nicht
    await waehleKategorie(kategorie, "buero");
    await expect(vorschlag).toHaveCount(0);
    await waehleKategorie(kategorie, "telefon");
    await expect(vorschlag).toContainText("Telefon nutzt man oft auch privat, laut Firmendaten zu 20 %.");
    await expect(privat).toHaveCount(0);
    // „Nur betrieblich“ blendet den Vorschlag für diese Position aus; dieselbe Kategorie noch einmal bringt ihn nicht zurück
    await vorschlag.getByRole("button", { name: "Nur betrieblich", exact: true }).click();
    await expect(vorschlag).toHaveCount(0);
    await expect(bruttoFeld(page)).toBeFocused();
    await waehleKategorie(kategorie, "telefon");
    await expect(vorschlag).toHaveCount(0);
    // Eine andere Kategorie und zurück schlägt wieder vor; angenommen steht „davon privat“ mit 20 % unter der Position
    await waehleKategorie(kategorie, "buero");
    await waehleKategorie(kategorie, "telefon");
    await vorschlag.getByRole("button", { name: "Privatanteil 20 %", exact: true }).click();
    await expect(privat).toHaveValue("20");
    await expect(privat).toBeFocused();
    await bruttoFeld(page).fill("34,99");
    // 20 % von 34,99 € sind 7,00 € (6,998 kaufmännisch gerundet)
    const privatBetrag = karte.getByLabel("Privat brutto Position 1 in Euro", { exact: true });
    await expect(privatBetrag).toHaveValue("7,00");
    // Die Namen über den Feldern sind ein <label> wie bei Kategorie und Betrag: Ein Klick darauf setzt den Fokus ins Feld
    await karte.locator("label", { hasText: /^Privat brutto$/ }).click();
    await expect(privatBetrag).toBeFocused();
    await karte.locator("label", { hasText: /^Prozent$/ }).click();
    await expect(privat).toBeFocused();
    // Abspalten geht nur einmal: Im Menü ist der Punkt gesperrt und sagt warum
    await karte.getByRole("button", { name: "Mehr zu Position 1", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: /^Privatanteil abspalten/ })).toBeDisabled();
    await expect(page.getByRole("menuitem", { name: /^Privatanteil abspalten/ })).toContainText("Steht schon als Zeile darunter");
    await page.keyboard.press("Escape");
    // „Position hinzufügen“ übernimmt Kategorie und Privatanteil der vorigen Position (Wunsch aus #2275)
    await positionHinzufuegen(page);
    await expect(kategorieFeld(page, 2)).toHaveValue(kategorieName("telefon"));
    await expect(karte.getByLabel("Prozent privat Position 2", { exact: true })).toHaveValue("20");
    // Das Kreuz entfernt nur den Privatanteil; der Fokus geht auf das Menü der Position, dort lässt er sich wieder abspalten
    await karte.getByRole("button", { name: "Privatanteil Position 1 entfernen", exact: true }).click();
    await expect(privat).toHaveCount(0);
    await expect(karte.getByRole("button", { name: "Mehr zu Position 1", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Privatanteil abspalten", exact: true }).click();
    await expect(privat).toHaveValue("20");
    // Leer sagt das Feld darunter, was hineingehört; mehr als zwei Nachkommastellen meldet es beim Verlassen, nicht erst beim
    // Speichern, und die Eingabe bleibt stehen (#2623)
    const feldHinweis = karte.getByText("Der private Anteil mit höchstens zwei Nachkommastellen, etwa 81,63.");
    await expect(feldHinweis).toHaveCount(0);
    await privat.fill("");
    await expect(feldHinweis).toBeVisible();
    // Am Handy braucht das Feld eine Tastatur mit Komma
    await expect(privat).toHaveAttribute("inputmode", "decimal");
    await expect(privat).toHaveAccessibleDescription("Der private Anteil mit höchstens zwei Nachkommastellen, etwa 81,63.");
    await privat.fill("81,6339");
    expect(await meldungBeimFokuswechsel(page, privat)).toBe(false);
    await expect(privat).toHaveAttribute("aria-invalid", "true");
    await expect(privat).toHaveAccessibleDescription("Höchstens zwei Nachkommastellen. Betrieblich 18,37 %, privat 81,63 %.");
    await expect(privat).toHaveValue("81,6339");
    await expect(feldHinweis).toHaveCount(0);
    await expect(karte.getByRole("alert")).toHaveCount(0);
    // Auch mit der Meldung am Feld barrierefrei (#2623); die axe-Läufe weiter unten sehen nur den gültigen Stand
    const mitMeldung = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
    expect(mitMeldung.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    await privat.fill("81,6339x");
    await expect(karte.getByText("Trag den Privatanteil als Wert von 0,01 bis 99,99 ein.")).toBeVisible();
    await expect(karte.getByRole("alert")).toHaveCount(0);
    await privat.press("Tab");
    await expect(privat).toHaveAccessibleDescription("Trag den Privatanteil als Wert von 0,01 bis 99,99 ein.");
    await expect(karte.getByRole("alert")).toHaveCount(0);
    await privat.fill("20");
    await expect(privat).not.toHaveAttribute("aria-invalid", "true");
    // Tippt jemand sofort nach dem Verlassen weiter, kommt die Meldung nicht nachträglich, sondern erst beim nächsten Verlassen
    await privat.evaluate((feld: HTMLInputElement) => {
      feld.blur();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(feld, "81,6339");
      feld.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.evaluate(() => new Promise((fertig) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(fertig)))));
    await expect(privat).toHaveValue("81,6339");
    await expect(privat).not.toHaveAttribute("aria-invalid", "true");
    await expect(karte.locator(".field-error")).toHaveCount(0);
    await privat.fill("20");
    // Nach einem gültigen Verlassen meldet das Feld eine neue Eingabe wieder erst beim nächsten Verlassen
    await privat.press("Tab");
    await privat.fill("81,6339");
    await expect(privat).not.toHaveAttribute("aria-invalid", "true");
    await privat.press("Tab");
    await expect(privat).toHaveAttribute("aria-invalid", "true");
    await privat.fill("20");
    // Statt des Prozentsatzes der Betrag (Entwurf R3): Er gilt, wie er eingegeben ist, das Prozentfeld zeigt, was er ergibt
    await karte.getByRole("button", { name: "Position 2 entfernen", exact: true }).click();
    await privatBetrag.fill("14,00");
    await expect(privat).toHaveValue("40");
    await privatBetrag.fill("15,00");
    await expect(privat).toHaveValue("42,87");
    await expect(karte.getByText("Gilt als Betrag, kein ganzer Prozentsatz. Ein Prozentsatz rechnet ihn neu.")).toBeVisible();
    // Über dem Brutto der Position: Speichern meldet es am Feld
    await privatBetrag.fill("40,00");
    await page.getByRole("button", { name: "Speichern" }).click();
    await expect(privatBetrag).toHaveAttribute("aria-invalid", "true");
    await expect(privatBetrag).toHaveAccessibleDescription(/unter 34,99\s€ brutto/);
    await privatBetrag.fill("15,00");
    const gespeichert = page.waitForResponse((r) => r.url().includes("/_serverFn/") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Speichern" }).click();
    expect((await gespeichert).ok()).toBe(true);
    await page.reload();
    await warteAufHydrierung(page);
    await expect(privatBetrag).toHaveValue("15,00");
    await expect(privat).toHaveValue("42,87");
    // Barrierefrei mit der geladenen Privatanteil-Zeile und ihrem Hinweis „Gilt als Betrag“: hell und dunkel, am Desktop und am Handy (#2623)
    const breiteVorher = page.viewportSize();
    // Breite und Modus kommen auch nach einem Verstoß zurück: Sonst hängt das Aufräumen unten am Handy in den
    // Firmendaten fest, und statt des Verstoßes meldet der Test nur die Zeitgrenze
    try {
      for (const modus of ["hell", "dunkel"] as const) {
        if (breiteVorher) await page.setViewportSize(breiteVorher);
        await page.evaluate((m) => localStorage.setItem("haben-modus", m), modus);
        await page.reload();
        await warteAufHydrierung(page);
        await expect(privat).toHaveValue("42,87");
        await expect(karte.getByText("Gilt als Betrag, kein ganzer Prozentsatz. Ein Prozentsatz rechnet ihn neu.")).toBeVisible();
        // Im Pull Request hell am Desktop und dunkel am Handy, nachts alle vier (nacht.ts)
        for (const width of kombinationen([1280, 375], (w) => w === (modus === "hell" ? 1280 : 375))) {
          await page.setViewportSize({ width, height: 900 });
          // Am Handy steht die Zeile im Blatt der Position (#1975)
          const handy = width < 640;
          if (handy) {
            await positionOeffnen(page, 1);
            await expect(positionBlatt(page).getByText("Gilt als Betrag, kein ganzer Prozentsatz. Ein Prozentsatz rechnet ihn neu.")).toBeVisible();
          }
          // Nur die Positionskarte bzw. das Blatt: Ein Verstoß irgendwo sonst auf der Belegseite soll diesen Test nicht mit
          // derselben Meldung fallen lassen
          const { violations } = await new AxeBuilder({ page })
            .include(handy ? ".position-blatt" : ".positionen-karte")
            .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
            .analyze();
          expect(
            violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
            `Privatanteil-Zeile, ${modus}, ${width} px`,
          ).toEqual([]);
          // Dieselbe Zeile mit der Meldung am Prozentfeld: Ihre Farbe (`--danger`) muss in beiden Modi und Breiten genug Kontrast haben
          const bereich = handy ? positionBlatt(page) : karte;
          const feld = bereich.getByLabel("Prozent privat Position 1", { exact: true });
          await feld.fill("81,6339");
          await feld.press("Tab");
          await expect(feld).toHaveAttribute("aria-invalid", "true");
          await expect(feld).toHaveAccessibleDescription("Höchstens zwei Nachkommastellen. Betrieblich 18,37 %, privat 81,63 %.");
          await expect(bereich.getByRole("alert")).toHaveCount(0);
          const mitMeldungAxe = await new AxeBuilder({ page })
            .include(handy ? ".position-blatt" : ".positionen-karte")
            .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
            .analyze();
          expect(
            mitMeldungAxe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
            `Privatanteil-Zeile mit Meldung am Prozentfeld, ${modus}, ${width} px`,
          ).toEqual([]);
          // Die ungespeicherte Eingabe verwirft das Neuladen (auch das Blatt geht damit zu): Der nächste Durchlauf startet vom
          // gespeicherten Stand, 15,00 € und 42,87 %
          await page.reload();
          await warteAufHydrierung(page);
          // Am Handy liegt das Feld im Blatt; die Karte zeigt es erst wieder nach dem Öffnen im nächsten Durchlauf
          if (!handy) await expect(privat).toHaveValue("42,87");
        }
      }
    } finally {
      if (breiteVorher) await page.setViewportSize(breiteVorher);
      await page.evaluate(() => localStorage.setItem("haben-modus", "hell"));
      await page.reload();
      await warteAufHydrierung(page);
    }
    // Der Beleg gehört nur diesem Test
    await belegLoeschen(page);
    await page.waitForURL(/\/belege(\?.*)?$/);
  } finally {
    // Die folgenden Tests rechnen ohne Vorgabe
    await vorgabe("");
  }
});

test("Beleg prüfen: Privatanteil nach Fläche über ⋯ nur bei Räumen, gespeichert und wieder geöffnet (#2721)", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "flaeche.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Hausverwaltung Muster") }]);
  await expect(page.getByText("flaeche.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /flaeche\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const karte = positionsKarte(page);
  const menue = karte.getByRole("button", { name: "Mehr zu Position 1", exact: true });
  const nachFlaeche = page.getByRole("menuitem", { name: /^Privatanteil nach Fläche/ });
  // Die Fläche gibt es nur bei Räumen, Miete und Arbeitszimmer: Beim Telefon steht sie nicht im Menü (DESIGN.md, Sonderfälle auf Abruf)
  await waehleKategorie(kategorieFeld(page), "telefon");
  await menue.click();
  await expect(page.getByRole("menuitem", { name: /^Privatanteil abspalten/ })).toBeVisible();
  await expect(nachFlaeche).toHaveCount(0);
  await page.keyboard.press("Escape");
  await waehleKategorie(kategorieFeld(page), "miete");
  await bruttoFeld(page).fill("1.150,00");
  await menue.click();
  await nachFlaeche.click();
  const betrieblich = karte.getByLabel("Betriebliche Fläche Position 1 in Quadratmetern", { exact: true });
  const ganze = karte.getByLabel("Ganze Fläche Position 1 in Quadratmetern", { exact: true });
  await expect(betrieblich).toBeFocused();
  await expect(betrieblich).toHaveAttribute("inputmode", "decimal");
  await betrieblich.fill("14,77");
  await ganze.fill("80,42");
  // Betrieblich aufgerundet, privat der Rest, die Entnahme nach B2 vom Brutto
  const rechnung = karte.getByText("= 18,3661 % betrieblich, aufgerundet auf 18,37 %, privat 81,63 %", { exact: true });
  await expect(rechnung).toBeVisible();
  const entnahmeFeld = karte.getByLabel("Privat brutto Position 1 in Euro", { exact: true });
  await expect(entnahmeFeld).toHaveValue("938,75");
  await expect(entnahmeFeld).toHaveAttribute("readonly", "");
  // Nur eine Zeile je Position: beide Punkte gesperrt mit Grund
  await menue.click();
  await expect(nachFlaeche).toBeDisabled();
  await expect(nachFlaeche).toContainText("Steht schon als Zeile darunter");
  await expect(page.getByRole("menuitem", { name: /^Privatanteil abspalten/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  // Was nicht geht, meldet die Zeile beim Verlassen
  await ganze.fill("14,77");
  await expect(ganze).not.toHaveAttribute("aria-invalid", "true");
  await ganze.press("Shift+Tab");
  await expect(betrieblich).toBeFocused();
  await expect(betrieblich).not.toHaveAttribute("aria-invalid", "true");
  await betrieblich.press("Tab");
  expect(await meldungBeimFokuswechsel(page, ganze)).toBe(false);
  const flaechenfehler = "Die betriebliche Fläche muss kleiner sein als die ganze. Ist alles betrieblich, entferne die Zeile.";
  await expect(karte.getByText(flaechenfehler, { exact: true })).toBeVisible();
  await expect(ganze).toHaveAccessibleDescription(flaechenfehler);
  await expect(betrieblich).toHaveAccessibleDescription(flaechenfehler);
  await expect(entnahmeFeld).toBeFocused();
  await expect(entnahmeFeld).toHaveAccessibleDescription("");
  await expect(ganze).toHaveAttribute("aria-invalid", "true");
  await expect(karte.getByRole("alert")).toHaveCount(0);
  await ganze.fill("80,42");
  await expect(ganze).not.toHaveAttribute("aria-invalid", "true");
  // Tippt jemand sofort nach dem Verlassen weiter, kommt die Meldung nicht nachträglich, sondern erst beim nächsten Verlassen
  await ganze.evaluate((feld: HTMLInputElement) => {
    feld.blur();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(feld, "14,77");
    feld.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.evaluate(() => new Promise((fertig) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(fertig)))));
  await expect(ganze).toHaveValue("14,77");
  await expect(ganze).not.toHaveAttribute("aria-invalid", "true");
  await expect(karte.locator(".field-error")).toHaveCount(0);
  await ganze.fill("80,42");
  const gespeichert = page.waitForResponse((r) => r.url().includes("/_serverFn/") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Speichern" }).click();
  expect((await gespeichert).ok()).toBe(true);
  // Wieder geöffnet steht die Zeile nach Fläche da, nicht „als Betrag“ (#2623)
  await page.reload();
  await warteAufHydrierung(page);
  await expect(betrieblich).toHaveValue("14,77");
  await expect(ganze).toHaveValue("80,42");
  await expect(rechnung).toBeVisible();
  await expect(karte.getByText("Gilt als Betrag", { exact: false })).toHaveCount(0);
  // Die Zeile nach Fläche ohne Verstöße gegen WCAG 2.2 AA
  const { violations } = await new AxeBuilder({ page })
    .include(".position-flaeche")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  // Mit 320 px läuft nichts über: die Felder bleiben in der grauen Fläche, das Kreuz steht darunter neben der Entnahme
  // (WCAG 1.4.10, #355). So schmal ist die Position ein Knopf, die Zeile steht im Blatt (#2846)
  const breiteVorher = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 720 });
  await positionOeffnen(page, 1);
  const blatt = positionBlatt(page);
  const entfernen = blatt.getByRole("button", { name: "Privatanteil nach Fläche Position 1 entfernen", exact: true });
  await expect(entfernen).toBeVisible();
  const flaecheBox = await blatt.locator(".flaeche-block").boundingBox();
  const kreuzBox = await entfernen.boundingBox();
  const ganzeBox = await blatt.getByLabel("Ganze Fläche Position 1 in Quadratmetern", { exact: true }).boundingBox();
  expect(flaecheBox && kreuzBox && ganzeBox).toBeTruthy();
  if (flaecheBox && kreuzBox && ganzeBox) {
    expect(ganzeBox.x + ganzeBox.width).toBeLessThanOrEqual(flaecheBox.x + flaecheBox.width);
    expect(kreuzBox.y).toBeGreaterThanOrEqual(flaecheBox.y + flaecheBox.height);
    expect(kreuzBox.x + kreuzBox.width).toBeLessThanOrEqual(flaecheBox.x + flaecheBox.width + 0.5);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await blattFertig(page);
  if (breiteVorher) await page.setViewportSize(breiteVorher);
  // Das Kreuz entfernt die Zeile; wer einen anderen Betrag will, spaltet neu ab
  await karte.getByRole("button", { name: "Privatanteil nach Fläche Position 1 entfernen", exact: true }).click();
  await expect(betrieblich).toHaveCount(0);
  // Der Beleg gehört nur diesem Test
  await belegLoeschen(page);
  await page.waitForURL(/\/belege(\?.*)?$/);
});

test("Beleg prüfen: Ein geleertes Kategoriefeld gilt sofort als leer, auch wenn Enter vor dem Verlassen speichert", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "kategorieleer.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Funknetz Mobil GmbH") }]);
  await expect(page.getByText("kategorieleer.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /kategorieleer\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const kategorie = page.getByLabel("Kategorie");
  const speichern = page.getByRole("button", { name: "Speichern", exact: true });
  await waehleKategorie(kategorie, "telefon");
  // Feld leeren und ohne es zu verlassen speichern: das erste Enter schließt die Liste, das zweite schickt das Formular ab
  await kategorie.fill("");
  await kategorie.press("Enter");
  await kategorie.press("Enter");
  await expect(speichern).toBeDisabled();
  await page.reload();
  await warteAufHydrierung(page);
  // Gespeichert ist, was im Feld stand: keine Kategorie, nicht die alte
  await expect(page.getByLabel("Kategorie")).toHaveValue("");
  await belegLoeschen(page);
  await page.waitForURL(/\/belege(\?.*)?$/);
});

test("Beleg prüfen: Nach dem Leeren mit den Pfeilen dieselbe Kategorie markiert, übernimmt Enter sie", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "kategoriepfeil.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Funknetz Mobil GmbH") }]);
  await expect(page.getByText("kategoriepfeil.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /kategoriepfeil\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const kategorie = page.getByLabel("Kategorie");
  await waehleKategorie(kategorie, "telefon");
  await kategorie.fill("");
  // Das leere Feld zeigt alle Kategorien und markiert keine: so lange abwärts, bis Telefon markiert ist
  const telefon = trefferliste(page)
    .getByRole("option")
    .filter({ has: page.getByText(kategorieName("telefon"), { exact: true }) });
  const telefonId = await telefon.getAttribute("id");
  for (let schritt = 0; schritt < 60 && (await kategorie.getAttribute("aria-activedescendant")) !== telefonId; schritt++) {
    await kategorie.press("ArrowDown");
  }
  await expect(kategorie).toHaveAttribute("aria-activedescendant", telefonId!);
  await kategorie.press("Enter");
  await expect(kategorie).toHaveValue(kategorieName("telefon"));
  // Der Beleg gehört nur diesem Test
  await belegLoeschen(page);
  await page.waitForURL(/\/belege(\?.*)?$/);
});

test("Beleg prüfen: Kategorien stehen in Gruppen, ein Beispiel hilft bei der Wahl (#1253)", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "gruppen.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Kopierladen Stadtmitte GmbH") }]);
  await expect(page.getByText("gruppen.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /gruppen\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const kategorie = page.getByLabel("Kategorie");
  await kategorie.click();
  // Alle Kategorien eines Belegs, in Gruppen geordnet; jeder Eintrag nennt seine Gruppe. Miete und Leasing von Geräten
  // stehen neben der Miete für Geschäftsräume (#2363). Dazu im Einzelunternehmen „Privatentnahme“ für eine ganz private
  // Position, als letzte Gruppe. Nicht abziehbare Geschenke stehen neben den abziehbaren (#2474)
  const liste = kategorie.locator("xpath=..").getByRole("option");
  // Seit #2391 mit dem häuslichen Arbeitszimmer eine Kategorie mehr, seit #2474 zusätzlich
  // „Geschenke über 50 EUR (nicht abziehbar)“, seit #2918 Verpackungsmaterial und Ausgangsfrachten, seit #3301 Entsorgung, seit #3374 Bezugsnebenkosten, seit #3601 Zölle und Einfuhrabgaben
  await expect(liste).toHaveCount(45);
  await expect(liste.filter({ hasText: "Waren und Fremdleistungen" })).toHaveText([
    /Wareneinkauf/,
    /Bezugsnebenkosten/,
    /Zölle und Einfuhrabgaben/,
    /Fremdleistungen \(/,
    /Verpackungsmaterial/,
    /Ausgangsfrachten/,
  ]);
  await expect(liste.last()).toContainText(/^Privatentnahme \([0-9]{4}\)Privat$/);
  await expect(liste.filter({ hasText: "Fahrzeug" })).toHaveCount(6);
  await expect(liste.filter({ hasText: "Räume und Ausstattung" })).toHaveText([
    /Miete für Geschäftsräume/,
    /Arbeitszimmer/,
    /Miete für Geräte/,
    /Leasing für Geräte/,
    /Reparatur/,
  ]);
  await expect(liste.filter({ hasText: "Geschenke an Geschäftspartner" })).toHaveText([/bis 50 €.*Werbung und Bewirtung/, /über 50 €.*Werbung und Bewirtung/]);
  await expect(liste.first()).toContainText("Büro und IT");
  await expect(page.getByText("Z. B. Hosting oder Software unter „Büro und IT“")).toBeVisible();
  await kategorie.press("Escape");
  await waehleKategorie(kategorie, "kfzBetrieb");
  await expect(kategorie).toHaveValue(kategorieName("kfzBetrieb"));
  await expect(page.getByText("Z. B. Hosting oder Software unter „Büro und IT“")).toBeHidden();
  // Die Suche findet auch nach der Nummer des Kontos (#1438)
  await kategorie.fill("Telefon");
  const nummer = ((await liste.filter({ hasText: "Telefon" }).first().textContent()) ?? "").match(/\(([0-9]{4})\)/)?.[1] ?? "";
  await kategorie.fill(nummer);
  await expect(liste).toHaveCount(1);
  await expect(liste).toContainText("Telefon");
  await kategorie.press("Escape");
  // Der Beleg gehört nur diesem Test. Gibt es noch einen offenen, geht es dort weiter
  const belegUrl = page.url();
  await belegLoeschen(page);
  await expect(page).not.toHaveURL(belegUrl);
});

test("Dauerbeleg: Position hinzufügen übernimmt die Kategorie der letzten und ihren ersten freien Steuersatz (#2952, #355)", async () => {
  await go("/dauerbelege/neu");
  await page.getByLabel("Bezeichnung").fill("Mietvertrag Steuersätze");
  await page.getByLabel("Lieferant", { exact: true }).fill("Hafen Immobilien GmbH");
  const kategorie = page.getByRole("combobox", { name: "Kategorie Position 1" });
  await waehleKategorie(kategorie, "miete");
  await nachweisWaehlen(page, "Gesondert ausgewiesen");
  await betragFeld(page, "Netto", 1).fill("100,00");
  await page.locator("input[type=file]").setInputFiles({ name: "miete.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") });
  await page.getByRole("button", { name: "Dauerbeleg anlegen" }).click();
  await page.waitForURL(/\/dauerbelege\/[0-9a-f-]{36}$/);

  await page.getByRole("button", { name: "Position hinzufügen", exact: true }).click();
  // Der Fokus geht in die neue Position (WCAG 2.4.3), sie trägt die Kategorie der letzten
  await expect(page.getByRole("combobox", { name: "Kategorie Position 2" })).toBeFocused();
  await expect(page.getByRole("combobox", { name: "Kategorie Position 2" })).toHaveValue(/^Miete/);
  // Miete trägt 19 % schon an Position 1: Die neue bekommt den ersten freien Satz und bietet 19 % nicht an
  const zweiterSatz = dauerSatz(page, 2);
  await expect(zweiterSatz).toHaveText("7 %");
  await zweiterSatz.click();
  await expect((await optionList(zweiterSatz)).getByRole("option", { name: "19 %", exact: true })).toHaveCount(0);
  await zweiterSatz.press("Escape");
  await waehleKategorie(page.getByRole("combobox", { name: "Kategorie Position 2" }), "internet");
  await satzWaehlen(page, 2, "19 %");
  // Entfernen gibt den Fokus an den nächsten Knopf davor (DESIGN.md, Positionen): aus der Mitte an den Mülleimer davor,
  // an der letzten übrigen an ihr ⋯, das jede Position hat (#355)
  await page.getByRole("button", { name: "Position hinzufügen", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Kategorie Position 3" })).toBeFocused();
  await page.getByRole("button", { name: "Position 2 entfernen", exact: true }).click();
  await expect(page.getByRole("button", { name: "Position 1 entfernen", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Position 2 entfernen", exact: true }).click();
  await expect(page.getByRole("button", { name: "Mehr zu Position 1", exact: true })).toBeFocused();
  // Nach dem × der Fläche steht der Fokus wieder auf ⋯ der Position, dort kommt sie wieder hinzu
  await page.getByRole("button", { name: "Mehr zu Position 1", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Privatanteil nach Fläche/ }).click();
  await page.getByRole("button", { name: "Privatanteil nach Fläche Position 1 entfernen", exact: true }).click();
  await expect(page.getByRole("button", { name: "Mehr zu Position 1", exact: true })).toBeFocused();
});

test("Dauerbeleg: Miete und Arbeitszimmer je mit Privatanteil nach Fläche ohne Steuerausweis zu 0 % (#355)", async () => {
  await go("/dauerbelege/neu");
  await page.getByLabel("Bezeichnung").fill("Wohnung mit Büro");
  await page.getByLabel("Lieferant", { exact: true }).fill("Hafen Immobilien GmbH");
  await page.getByLabel("Erster Beleg am").fill(day(30));
  await page
    .locator("input[type=file]")
    .setInputFiles([{ name: "mietvertrag-wohnung.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% Wohnung\n%%EOF\n") }]);
  // Ohne Steuerausweis stehen beide Positionen und ihre Entnahmen zu 0 %; je Position eine Entnahme ist kein doppelter Satz
  await waehleKategorie(page.getByRole("combobox", { name: "Kategorie Position 1" }), "miete");
  await betragFeld(page, "Betrag", 1).fill("1.000,00");
  await page.getByRole("button", { name: "Position hinzufügen", exact: true }).click();
  await waehleKategorie(page.getByRole("combobox", { name: "Kategorie Position 2" }), "arbeitszimmer");
  await betragFeld(page, "Betrag", 2).fill("200,00");
  for (const nummer of [1, 2]) {
    await page.getByRole("button", { name: `Mehr zu Position ${nummer}`, exact: true }).click();
    await page.getByRole("menuitem", { name: /^Privatanteil nach Fläche/ }).click();
    await page.getByLabel(`Betriebliche Fläche Position ${nummer} in Quadratmetern`, { exact: true }).fill("14,77");
    await page.getByLabel(`Ganze Fläche Position ${nummer} in Quadratmetern`, { exact: true }).fill("80,42");
  }
  await page.getByRole("button", { name: "Dauerbeleg anlegen" }).click();
  await page.waitForURL(/\/dauerbelege\/[0-9a-f-]{36}$/);
  // Wieder geöffnet: beide Flächen da, die Entnahme je Position aus der Fläche
  await expect(page.getByLabel("Ganze Fläche Position 2 in Quadratmetern", { exact: true })).toHaveValue("80,42");
  await expect(page.getByLabel("Privat Position 1 in Euro", { exact: true })).toHaveValue("816,30");
  await expect(page.getByLabel("Privat Position 2 in Euro", { exact: true })).toHaveValue("163,26");
  await kopfAktion(page, "Vorlage löschen");
  await bestaetigen(page, "Vorlage löschen");
  await page.waitForURL(/\/dauerbelege$/);
});

test("Dauerbeleg: Fläche unter „Nicht ausgewiesen“ bleibt nach dem Wechsel zurück zum Steuerausweis an der Miete (#355)", async () => {
  await go("/dauerbelege/neu");
  await page.getByLabel("Bezeichnung").fill("Wohnung Wechsel Ausweis");
  await page.getByLabel("Lieferant", { exact: true }).fill("Hafen Immobilien GmbH");
  await page.getByLabel("Erster Beleg am").fill(day(30));
  await page
    .locator("input[type=file]")
    .setInputFiles([{ name: "mietvertrag-wechsel.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% Wechsel\n%%EOF\n") }]);
  // Steuerfreie Miete zu 0 % und Internet zu 19 %, wie im Review (Thomas)
  await nachweisWaehlen(page, "Gesondert ausgewiesen");
  await waehleKategorie(page.getByRole("combobox", { name: "Kategorie Position 1" }), "miete");
  await satzWaehlen(page, 1, "0 %");
  await betragFeld(page, "Netto", 1).fill("1.000,00");
  await page.getByRole("button", { name: "Position hinzufügen", exact: true }).click();
  await waehleKategorie(page.getByRole("combobox", { name: "Kategorie Position 2" }), "internet");
  await satzWaehlen(page, 2, "19 %");
  await betragFeld(page, "Netto", 2).fill("100,00");
  // Unter „Nicht ausgewiesen“ die Fläche an der Miete, dann zurück: Die Entnahme folgt dem Satz der Miete
  await nachweisWaehlen(page, "Nicht ausgewiesen");
  await page.getByRole("button", { name: "Mehr zu Position 1", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Privatanteil nach Fläche/ }).click();
  await page.getByLabel("Betriebliche Fläche Position 1 in Quadratmetern", { exact: true }).fill("40");
  await page.getByLabel("Ganze Fläche Position 1 in Quadratmetern", { exact: true }).fill("80");
  await nachweisWaehlen(page, "Gesondert ausgewiesen");
  await expect(dauerSatz(page, 1)).toHaveText("0 %");
  await page.getByRole("button", { name: "Dauerbeleg anlegen" }).click();
  await page.waitForURL(/\/dauerbelege\/[0-9a-f-]{36}$/);
  // Wieder geöffnet: Fläche und Entnahme stehen noch an der Miete
  await expect(page.getByLabel("Ganze Fläche Position 1 in Quadratmetern", { exact: true })).toHaveValue("80");
  await expect(page.getByLabel("Privat netto Position 1 in Euro", { exact: true })).toHaveValue("500,00");
  await expect(dauerSatz(page, 1)).toHaveText("0 %");
  await kopfAktion(page, "Vorlage löschen");
  await bestaetigen(page, "Vorlage löschen");
  await page.waitForURL(/\/dauerbelege$/);
});

test("Dauerbeleg: Ein geleertes Kategoriefeld der Position verlangt beim Anlegen per Enter wieder eine Kategorie", async () => {
  await go("/dauerbelege/neu");
  // Alles andere ist ausgefüllt: Nur die Kategorie hält das Anlegen auf
  await page.getByLabel("Bezeichnung").fill("Lagerraum Kategorie leer");
  await page.getByLabel("Lieferant", { exact: true }).fill("Hafen Immobilien GmbH");
  await page.getByLabel("Erster Beleg am").fill(day(30));
  await page
    .locator("input[type=file]")
    .setInputFiles([{ name: "lagervertrag.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% Lagervertrag\n%%EOF\n") }]);
  await betragFeld(page, "Betrag", 1).fill("80,00");
  const vorlageKategorie = page.getByRole("combobox", { name: "Kategorie Position 1" });
  await waehleKategorie(vorlageKategorie, "miete");
  await vorlageKategorie.fill("");
  await vorlageKategorie.press("Enter");
  await vorlageKategorie.press("Enter");
  await expect(vorlageKategorie).toHaveAccessibleDescription("Wähle die Kategorie.");
  await expect(page).toHaveURL(/\/dauerbelege\/neu$/);
});

test("Dauerbeleg: Eingaben direkt nach dem Speichern und nach Pausieren bleiben erhalten (#1793)", async () => {
  await go("/dauerbelege/neu");
  const bezeichnung = page.getByLabel("Bezeichnung");
  await bezeichnung.fill("Lagerraum Sperre");
  await page.getByLabel("Lieferant", { exact: true }).fill("Hafen Immobilien GmbH");
  await waehleKategorie(page.getByRole("combobox", { name: "Kategorie Position 1" }), "miete");
  await page.getByLabel("Erster Beleg am").fill(day(30));
  await page
    .locator("input[type=file]")
    .setInputFiles([{ name: "lagervertrag.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% Lagervertrag\n%%EOF\n") }]);
  await betragFeld(page, "Betrag", 1).fill("80,00");
  await page.getByRole("button", { name: "Dauerbeleg anlegen" }).click();
  await page.waitForURL(/\/dauerbelege\/[0-9a-f-]{36}$/);
  // Das Formular der neuen Seite, nicht mehr das von „neu“
  await expect(page.getByRole("heading", { name: "Lagerraum Sperre", level: 1 })).toBeVisible();

  await bezeichnung.fill("Lagerraum gespeichert");
  await eingabeNachAktion(page, {
    aktion: page.getByRole("button", { name: "Speichern", exact: true }),
    feld: bezeichnung,
    text: "Gleich danach getippt",
    neuGeladen: page.getByRole("heading", { name: "Lagerraum gespeichert", level: 1 }),
  });
  // Pausieren baut das Formular ebenso neu auf. Die Eingabe davor ist ungespeichert, deshalb erst die Rückfrage (#1805)
  await kopfAktion(page, "Pausieren");
  await eingabeNachAktion(page, {
    aktion: page.getByRole("dialog").getByRole("button", { name: "Trotzdem pausieren", exact: true }),
    feld: bezeichnung,
    text: "Nach dem Pausieren getippt",
    neuGeladen: page.getByText(/Pausiert: Bis zum Fortsetzen/),
  });
});

test("Dauerbeleg: Kurz nacheinander gespeichert, baut sich das Formular jedes Mal neu auf (#1804)", async () => {
  // Der Dauerbeleg aus dem Test davor
  await kurzNacheinanderSpeichern({
    feld: page.getByLabel("Bezeichnung"),
    speichern: page.getByRole("button", { name: "Speichern", exact: true }),
    texte: ["Lagerraum eins", "Lagerraum zwei", "Lagerraum drei"],
  });
});

test("Dauerbeleg: Speichern schlägt fehl, der Fokus steht danach wieder im Feld (#1793)", async () => {
  // Der Dauerbeleg aus den Tests davor
  await fokusNachFehlschlag(page, page.getByLabel("Bezeichnung"));
  // Der Dauerbeleg gehört nur diesen drei Tests
  await kopfAktion(page, "Vorlage löschen");
  await bestaetigen(page, "Vorlage löschen");
  await expect(page).toHaveURL(/\/dauerbelege(?:\?.*)?$/);
});

test("Dauerbeleg: Pausieren und Fortsetzen fragen bei ungespeicherten Änderungen nach, Beenden immer (#1805, #355)", async () => {
  await go("/dauerbelege/neu");
  const bezeichnung = page.getByLabel("Bezeichnung");
  await bezeichnung.fill("Lagerraum Rückfrage");
  await page.getByLabel("Lieferant", { exact: true }).fill("Hafen Immobilien GmbH");
  await waehleKategorie(page.getByRole("combobox", { name: "Kategorie Position 1" }), "miete");
  await page.getByLabel("Erster Beleg am").fill(day(30));
  await page
    .locator("input[type=file]")
    .setInputFiles([{ name: "lagervertrag.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% Lagervertrag Rückfrage\n%%EOF\n") }]);
  await nachweisWaehlen(page, "Gesondert ausgewiesen");
  await betragFeld(page, "Netto", 1).fill("80,00");
  await page.getByRole("button", { name: "Dauerbeleg anlegen" }).click();
  await page.waitForURL(/\/dauerbelege\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Lagerraum Rückfrage", level: 1 })).toBeVisible();
  const dialog = page.getByRole("dialog");
  const aktiv = page.getByText(/^Aktiv: Haben legt/);
  const pausiert = page.getByText(/^Pausiert: Bis zum Fortsetzen/);
  const brutto = betragFeld(page, "Brutto", 1);
  const steuer = betragFeld(page, "Umsatzsteuer", 1);
  // Nur eine aktive Vorlage nennt den nächsten Beleg: Pausiert oder beendet entsteht an dem Tag keiner
  const naechster = page.getByRole("heading", { name: "Nächster Beleg" });
  await expect(naechster).toBeVisible();

  // Ohne Änderungen wie bisher: kein Dialog, auch nicht nach Zurücktippen. Danach gilt das Brutto als zuletzt eingegeben
  // und die Steuer als von Hand geändert; gespeichert würde trotzdem dasselbe
  await brutto.fill("95,21");
  await brutto.fill("95,20");
  await kopfAktion(page, "Pausieren");
  await expect(pausiert).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(naechster).toHaveCount(0);
  await steuer.fill("15,21");
  await steuer.fill("15,20");
  await kopfAktion(page, "Fortsetzen");
  await expect(aktiv).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(naechster).toBeVisible();

  // Mit Änderung: Abbrechen lässt Status und Eingabe stehen
  await bezeichnung.fill("Lagerraum ungespeichert");
  await kopfAktion(page, "Pausieren");
  await expect(page.getByRole("dialog", { name: "Lagerraum Rückfrage pausieren?" })).toContainText(
    "Das Formular hat ungespeicherte Änderungen. Beim Pausieren gehen sie verloren.",
  );
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(bezeichnung).toHaveValue("Lagerraum ungespeichert");
  await expect(aktiv).toBeVisible();
  // Bestätigt: pausiert, die Änderung ist verworfen
  await kopfAktion(page, "Pausieren");
  await bestaetigen(page, "Trotzdem pausieren");
  await expect(pausiert).toBeVisible();
  await expect(bezeichnung).toHaveValue("Lagerraum Rückfrage");

  // Fortsetzen ebenso
  await bezeichnung.fill("Lagerraum ungespeichert");
  await kopfAktion(page, "Fortsetzen");
  await expect(page.getByRole("dialog", { name: "Lagerraum Rückfrage fortsetzen?" })).toContainText("Beim Fortsetzen gehen sie verloren.");
  await bestaetigen(page, "Trotzdem fortsetzen");
  await expect(aktiv).toBeVisible();
  await expect(bezeichnung).toHaveValue("Lagerraum Rückfrage");

  // Beenden stoppt die Vorlage (#3111) und fragt deshalb immer nach, neutral wie Pausieren (#355); mit Änderung nennt
  // dieselbe Rückfrage den Verlust
  const beendenFrage = page.getByRole("dialog", { name: "Lagerraum Rückfrage beenden?" });
  await kopfAktion(page, "Beenden");
  await expect(beendenFrage).toContainText("Beenden: Es entstehen keine Belege mehr");
  await expect(beendenFrage).not.toContainText("ungespeicherte Änderungen");
  await expect(beendenFrage.getByRole("button", { name: "Beenden", exact: true })).not.toHaveClass(/btn-destructive/);
  await beendenFrage.getByRole("button", { name: "Abbrechen" }).click();
  await expect(aktiv).toBeVisible();
  await bezeichnung.fill("Lagerraum ungespeichert");
  await kopfAktion(page, "Beenden");
  await expect(beendenFrage).toContainText("Das Formular hat ungespeicherte Änderungen. Beim Beenden gehen sie verloren.");
  await bestaetigen(page, "Beenden");
  await expect(page.getByText(/^Beendet: Es entstehen keine Belege mehr/)).toBeVisible();
  await expect(page.locator(".page-head").getByText("Beendet", { exact: true })).toBeVisible();
  // Beendet: kein großes Formular, kein nächster Beleg; der Block bietet Ende und Datei an, das Menü Fortsetzen (#3111)
  await expect(bezeichnung).toHaveCount(0);
  await expect(naechster).toHaveCount(0);
  const endeFeld = page.getByLabel("Endet nach dem (optional)");
  await expect(endeFeld).toBeVisible();
  await expect(page.getByRole("button", { name: "Speichern", exact: true })).toBeVisible();

  // Ungültig getipptes Datum: der Block hält das Absenden auf (ref={pruefung.form}), setzt den Fokus aufs Feld und zeigt
  // die Meldung des Felds, statt still das gespeicherte Ende zu schicken
  await endeFeld.fill("31.02.2027");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(endeFeld).toBeFocused();
  await expect(page.getByText("Den 31.02.2027 gibt es nicht, der Februar 2027 hat 28 Tage.")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Gespeichert." })).toHaveCount(0);
  await endeFeld.fill("");

  // Mit ungespeicherter Änderung im Block fragt Fortsetzen nach (#1805); Abbrechen lässt die beendete Vorlage stehen
  await endeFeld.fill(day(60));
  await kopfAktion(page, "Fortsetzen");
  await expect(page.getByRole("dialog", { name: "Lagerraum Rückfrage fortsetzen?" })).toContainText("Beim Fortsetzen gehen sie verloren.");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".page-head").getByText("Beendet", { exact: true })).toBeVisible();

  // Fortsetzen → wieder aktiv, erster Termin ab heute, kein Block mehr; danach ändern und speichern
  await kopfAktion(page, "Fortsetzen");
  await bestaetigen(page, "Trotzdem fortsetzen");
  await expect(aktiv).toBeVisible();
  await expect(naechster).toBeVisible();
  // Der Block ist weg, das große Formular ist wieder da (es trägt das Feld „Endet nach dem“ ebenfalls)
  await expect(page.getByRole("heading", { name: "Ende verschieben" })).toHaveCount(0);
  await expect(page.locator("#dauerbeleg-form")).toBeVisible();
  await bezeichnung.fill("Lagerraum wieder da");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Lagerraum wieder da", level: 1 })).toBeVisible();

  // Löschen fragt ohne Formular wie bisher; der Dauerbeleg gehört nur diesem Test
  await kopfAktion(page, "Vorlage löschen");
  await bestaetigen(page, "Vorlage löschen");
  await expect(page).toHaveURL(/\/dauerbelege(?:\?.*)?$/);
});

test("Dauerbeleg: Wechsel ohne Neuladen zu einem mit gleichem Zeitstempel zeigt dessen Angaben, die Meldung des vorigen geht (#1839)", async () => {
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  const termin = day(30);
  const betrag = (net: number) => JSON.stringify([{ taxRate: 1900, net, tax: Math.round(net * 0.19), category: "miete" }]);
  const bezeichnung = page.getByLabel("Bezeichnung");
  const lieferant = page.getByLabel("Lieferant", { exact: true });
  const gespeichert = page.getByRole("status").filter({ hasText: "Gespeichert." });
  try {
    // Zwei pausierte Vorlagen ohne Datei in einer Anweisung, also mit demselben updated_at
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'e2e', true)`;
      await tx`insert into recurring_documents (name, status, supplier_name, amounts, recurrence, anchor_day, start_date, next_date)
        values ('Stellplatz Wechsel Nord', 'pausiert', 'Parkhaus Nord GmbH', ${betrag(5000)}::jsonb, 'P1M', ${Number(termin.slice(8))}, ${termin}, ${termin}),
          ('Stellplatz Wechsel Süd', 'pausiert', 'Parkhaus Süd GmbH', ${betrag(7000)}::jsonb, 'P1M', ${Number(termin.slice(8))}, ${termin}, ${termin})`;
    });
    await go("/dauerbelege");
    await ueberSchnellsuche(page, "Stellplatz Wechsel Nord", /Stellplatz Wechsel Nord/);
    await expect(page.getByRole("heading", { level: 1, name: "Stellplatz Wechsel Nord" })).toBeVisible();
    await expect(lieferant).toHaveValue("Parkhaus Nord GmbH");
    await ueberSchnellsuche(page, "Stellplatz Wechsel Süd", /Stellplatz Wechsel Süd/);
    await expect(page.getByRole("heading", { level: 1, name: "Stellplatz Wechsel Süd" })).toBeVisible();
    await expect(bezeichnung).toHaveValue("Stellplatz Wechsel Süd");
    await expect(lieferant).toHaveValue("Parkhaus Süd GmbH");
    // Ohne Steuerausweis (tax_shown ab Werk aus) heißt das Feld „Betrag“
    await expect(betragFeld(page, "Betrag", 1)).toHaveValue("70,00");

    // Gespeichert, dann zurück: Die Meldung gehört zur anderen Vorlage
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await expect(gespeichert).toBeVisible();
    await ueberSchnellsuche(page, "Stellplatz Wechsel Nord", /Stellplatz Wechsel Nord/);
    await expect(bezeichnung).toHaveValue("Stellplatz Wechsel Nord");
    await expect(gespeichert).toHaveCount(0);
  } finally {
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'e2e', true)`;
      await tx`delete from recurring_documents where name like 'Stellplatz Wechsel %'`;
    });
    await sql.end();
  }
});

test("Seiten mit den Daten dieses Abschnitts ohne axe-Verstöße", async () => {
  await ohneAxeVerstoesse(page, ["/belege", "/dauerbelege"]);
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});
