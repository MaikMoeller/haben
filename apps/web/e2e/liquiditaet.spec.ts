import { expect, type Page, test } from "@playwright/test";
import { horizontEnde, zeitraumImDateinamen } from "@haben/core";
import { readFile } from "node:fs/promises";
import { currentDay, SESSION, UEBERSICHT_TITEL } from "./daten.ts";
import { axeVerstoesse } from "./einrichtung.ts";
import { HANDY } from "./kopfzeile.ts";
import { planSperre } from "./plan-sperre.ts";
import { gehe } from "./warten.ts";

/*
 * Liquiditätsvorschau (#1381) mit den Daten aus dem Grundbestand (offene Rechnungen, Dauerbeleg Miete): über den Link der Auswertungen
 * öffnen, Horizont umschalten, einen Zeitraum aufklappen und von einem Posten zu seiner Quelle springen, Überfälliges mit Status
 * und eigentlichem Termin, überfällige Forderungen ausblenden, Verbindlichkeiten zum Skonto-Termin (#2538) ein- und ausschalten;
 * Mindestbestand einstellen mit Hinweis, Linie und Aufgabe in der Übersicht;
 * Lohn in der Vorschau einschalten, vom Posten in den Monat der Abrechnung und von den Beiträgen ins SV-Meldeportal springen;
 * Export als CSV und PDF mit der gezeigten Auswahl (#2539).
 */

test.use({ storageState: SESSION });
planSperre(test, "geteilt");

/** Paare von Texten im Element, deren Zeilen sich überdecken */
function ueberlagerteTexte(element: Element): string[] {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const texte: { text: string; box: DOMRect }[] = [];
  while (walker.nextNode()) {
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    for (const box of range.getClientRects()) if (box.width > 1) texte.push({ text: walker.currentNode.textContent ?? "", box });
  }
  return texte.flatMap((a, i) =>
    texte
      .slice(i + 1)
      .filter(
        (b) =>
          Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 1 &&
          Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 4,
      )
      .map((b) => `${a.text} | ${b.text}`),
  );
}

test("Liquidität: Horizont umschalten, Zeitraum aufklappen, Posten bis zur Quelle", async ({ page }) => {
  await gehe(page, "/auswertungen");
  await page.locator(".page-head").getByRole("link", { name: "Liquidität" }).click();
  await expect(page).toHaveURL(/\/auswertungen\/liquiditaet$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Liquiditätsvorschau");
  await expect(page.getByRole("table", { name: "Liquiditätsvorschau 13 Wochen" })).toBeVisible();

  await page.getByLabel("Horizont").selectOption("12m");
  await expect(page).toHaveURL(/horizont=12m/);
  const tabelle = page.getByRole("table", { name: "Liquiditätsvorschau 12 Monate" });
  await expect(tabelle.getByRole("columnheader", { name: "Monat" })).toBeVisible();
  await expect(tabelle.getByRole("rowheader", { name: "Gesamt" })).toBeVisible();

  // Der Dauerbeleg Miete aus dem Grundbestand kommt jeden Monat: Der erste Zeitraum mit Posten klappt auf
  const umschalter = tabelle.locator("a[aria-expanded]").first();
  await umschalter.click();
  await expect(umschalter).toHaveAttribute("aria-expanded", "true");
  const posten = page.locator(".liq-posten");
  await expect(posten).toBeVisible();
  await expect(posten.getByRole("columnheader", { name: "Sicherheit" })).toBeVisible();
  await posten.locator('a[href*="/rechnungen/"], a[href*="/belege/"], a[href*="/dauerbelege/"]').first().click();
  await expect(page).toHaveURL(/\/(rechnungen|belege|dauerbelege)\/[0-9a-f-]{36}$/);
});

test("Liquidität: Export als CSV und PDF mit der gezeigten Auswahl (#2539)", async ({ page }) => {
  await gehe(page, "/auswertungen/liquiditaet?horizont=4w&ueberfaellige=false&skonto=true");
  const kopf = page.locator(".page-head");
  const heute = currentDay();
  const zeitraum = zeitraumImDateinamen({ von: heute, bis: horizontEnde(heute, "4w") });
  const dateiname = `Liquiditätsvorschau-${zeitraum}-Mustermann-IT-Max-Mustermann`;
  for (const format of ["csv", "pdf"] as const) {
    const link = kopf.getByRole("link", { name: format.toUpperCase(), exact: true });
    await expect(link).toHaveAttribute("href", `/api/auswertungen/liquiditaet/${format}?horizont=4w&ueberfaellige=false&skonto=true`);
    const download = page.waitForEvent("download");
    await link.click();
    const datei = await download;
    expect(datei.suggestedFilename()).toBe(`${dateiname}.${format}`);
    const inhalt = await readFile((await datei.path())!);
    if (format === "csv") expect(inhalt.toString("utf8")).toContain("Horizont;4 Wochen (");
    else expect(inhalt.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  }
});

test("Liquidität: Überfälliges steht heute mit Status „Überfällig“ und dem eigentlichen Termin", async ({ page }) => {
  await gehe(page, "/auswertungen/liquiditaet?horizont=12m");
  // Überfälliges steht heute, also im ersten Zeitraum
  await page.getByRole("table", { name: "Liquiditätsvorschau 12 Monate" }).locator("a[aria-expanded]").first().click();
  const posten = page.locator(".liq-posten tbody tr");
  // Der Beleg aus dem Grundbestand war am 25.10.2025 fällig und ist nicht bezahlt
  const beleg = posten.filter({ hasText: "2025-4711" });
  const status = beleg.locator(".status.status-warn.status-urgent");
  await expect(status.locator(".status-label")).toHaveText("Überfällig");
  await expect(status.locator(".status-detail")).toHaveText("fällig 25.10.2025");
  // Jeder überfällige Posten nennt seinen Termin, Steuertermine wie Belege
  for (const zeile of await posten.filter({ hasText: "Überfällig" }).all()) {
    await expect(zeile.locator(".status-detail")).toHaveText(/^fällig \d\d\.\d\d\.\d{4}$/);
  }
});

test("Liquidität: Schalter für überfällige Forderungen und Skonto-Termin stehen in der Adresse, 4 Wochen je Woche", async ({ page }) => {
  await test.step("überfällige Forderungen ausblenden und 4 Wochen je Woche", async () => {
    await gehe(page, "/auswertungen/liquiditaet?horizont=4w");
    const tabelle = page.getByRole("table", { name: "Liquiditätsvorschau 4 Wochen" });
    await expect(tabelle.getByRole("columnheader", { name: "Woche" })).toBeVisible();
    await page.getByLabel("Überfällige Forderungen einrechnen").uncheck();
    await expect(page).toHaveURL(/ueberfaellige=false/);
    await expect(page.getByLabel("Überfällige Forderungen einrechnen")).not.toBeChecked();
    await expect(tabelle.locator("tbody tr").first()).toBeVisible();
  });
  await test.step("Verbindlichkeiten zum Skonto-Termin, ab Werk aus, steht eingeschaltet in der Adresse", async () => {
    await gehe(page, "/auswertungen/liquiditaet?horizont=4w");
    const schalter = page.getByLabel("Verbindlichkeiten zum Skonto-Termin");
    await expect(schalter).not.toBeChecked();
    await schalter.check();
    await expect(page).toHaveURL(/horizont=4w&skonto=true/);
    await expect(page.getByRole("table", { name: "Liquiditätsvorschau 4 Wochen" }).locator("tbody tr").first()).toBeVisible();
    // Neu geladen aus der Adresse: Der Schalter bleibt an
    await gehe(page, "/auswertungen/liquiditaet?horizont=4w&skonto=true");
    await expect(page.getByLabel("Verbindlichkeiten zum Skonto-Termin")).toBeChecked();
    await page.getByLabel("Verbindlichkeiten zum Skonto-Termin").uncheck();
    await expect(page).not.toHaveURL(/skonto=/);
  });
});

test("Liquidität am Handy: Horizont und Schalter stehen ganz im Bild", async ({ page }) => {
  await page.setViewportSize(HANDY);
  await gehe(page, "/auswertungen/liquiditaet");
  await expect(page.locator(".liq-wahl label.checkbox")).toHaveCount(2);
  for (const element of [page.getByLabel("Horizont"), ...(await page.locator(".liq-wahl label.checkbox").all())]) {
    const box = await element.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(HANDY.width);
  }
});

test("Liquidität am Handy: Der Verlauf und seine Posten passen ins Bild, nichts liegt hinter dem Rand", async ({ page }) => {
  await page.setViewportSize(HANDY);
  await gehe(page, "/auswertungen/liquiditaet?horizont=12m");
  await page.locator(".liq-table a[aria-expanded]").first().click();
  await expect(page.locator(".liq-posten")).toBeVisible();
  for (const tabelle of [".liq-table", ".liq-posten"]) {
    const { inhalt, platz } = await page.locator(tabelle).evaluate((t) => ({ inhalt: t.scrollWidth, platz: t.clientWidth }));
    expect(inhalt, tabelle).toBeLessThanOrEqual(platz);
  }
  // Statt der Spaltenköpfe nennt jeder Betrag, was er ist
  const beschriftung = await page.locator(".liq-table > tfoot td:visible").evaluateAll((zellen) => zellen.map((z) => getComputedStyle(z, "::before").content));
  expect(beschriftung).toEqual(['"Eingänge"', '"Ausgänge"', '"Ende"', '"Tiefster Stand"']);
  expect(await axeVerstoesse(page)).toEqual([]);
});

// Der Mindestbestand gehört zu den Daten, die „mit-daten“ teilt: Brach der Test ab, bevor er ihn entfernte, entfernt ihn
// afterAll. In der Gruppe läuft es nur im Worker dieser Tests, nicht in einem, der die übrigen Tests der Datei nahm; die Tests
// der Gruppe laufen nacheinander, weil jeder den Mindestbestand ändert.
test.describe("Mindestbestand", () => {
  test.describe.configure({ mode: "serial" });
  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage({ storageState: SESSION });
    await gehe(page, "/auswertungen/liquiditaet");
    const feld = page.getByRole("textbox", { name: "Mindestbestand" });
    if ((await feld.inputValue()) !== "") {
      await feld.fill("");
      await page.getByRole("region", { name: "Mindestbestand" }).getByRole("button", { name: "Speichern", exact: true }).click();
      await expect(page.getByText("Mindestbestand entfernt.")).toBeVisible();
    }
    await page.close();
  });

  test("einstellen, Hinweis und Linie auf der Seite, Aufgabe in der Übersicht, wieder entfernen", async ({ page }) => {
    await gehe(page, "/auswertungen/liquiditaet");
    const karte = page.locator("section.card").filter({ has: page.getByRole("heading", { name: "Mindestbestand", exact: true }) });
    const feld = karte.getByLabel("Mindestbestand");
    await expect(feld).toHaveValue("");
    await expect(page.locator(".chart .grenze")).toHaveCount(0);

    // Prüfung beim Absenden: kein Betrag
    await feld.fill("viel");
    await karte.getByRole("button", { name: "Speichern" }).click();
    await expect(feld).toHaveAttribute("aria-invalid", "true");

    // Weit über dem Kontostand: schon heute darunter
    await feld.fill("10.000.000,00");
    await karte.getByRole("button", { name: "Speichern" }).click();
    // Die Meldung nennt das Ergebnis, weil der Hinweis oben auf der Seite außer Sicht steht
    await expect(karte.getByRole("status")).toHaveText(/^Mindestbestand gespeichert\. Der Kontostand unterschreitet ihn am \d\d\.\d\d\.\d{4}\.$/);
    await expect(
      page
        .getByRole("note")
        .filter({ hasText: /^Kontostand unterschreitet Mindestbestand am \d\d\.\d\d\.\d{4}\. Erwartet .+ unter dem Mindestbestand von 10\.000\.000,00/ }),
    ).toBeVisible();
    await expect(page.locator(".chart .grenze")).toHaveCount(1);
    // Die Tabelle markiert den ersten Zeitraum darunter, nur diesen
    await expect(page.locator(".liq-table").getByText("Unter Mindestbestand")).toHaveCount(1);
    await expect(page.locator(".liq-table > tbody > tr").first()).toContainText(/Unter Mindestbestand erstmals am \d\d\.\d\d\./);
    // Am Handy steht der Status neben dem Ende, das mit Szenario eine Zeile mehr hat: Nichts liegt übereinander oder hinter dem Rand
    for (const width of [HANDY.width, 320]) {
      await page.setViewportSize({ width, height: HANDY.height });
      await gehe(page, "/auswertungen/liquiditaet?horizont=12m&szenario=alle&tage=60");
      const erste = page.locator(".liq-table > tbody > tr").filter({ hasText: "Unter Mindestbestand" });
      // Am Monatsende liegt der nächste Werktag erst im zweiten Zeitraum, dann fehlt die Zeile im ersten: selbst ergänzen
      await erste.locator('[data-label="Ende"]').evaluate((zelle) => {
        if (!zelle.textContent?.includes("ohne Szenario"))
          zelle.insertAdjacentHTML("beforeend", '<div class="small muted">ohne Szenario 17.851,70\u00a0€</div>');
      });
      expect(await erste.evaluate(ueberlagerteTexte), `${width} px`).toEqual([]);
      const { inhalt, platz } = await page.locator(".liq-table").evaluate((t) => ({ inhalt: t.scrollWidth, platz: t.clientWidth }));
      expect(inhalt, `${width} px`).toBeLessThanOrEqual(platz);
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await gehe(page, "/auswertungen/liquiditaet");
    // barrierefreiheit.spec.ts sieht die Seite ohne Mindestbestand; Hinweis und Linie nur hier
    expect(await axeVerstoesse(page)).toEqual([]);

    await gehe(page, "/");
    // Nahe Fristen stehen vorn, die früheste zuerst; überfällige können die Aufgabe hinter „n weitere“ schieben (TrimmedList)
    const weitere = page.getByRole("region", { name: "Zu erledigen" }).getByRole("button", { name: /^\d+ weitere$/ });
    if ((await weitere.count()) > 0) await weitere.click();
    const aufgabe = page.getByRole("link", { name: /Kontostand unterschreitet Mindestbestand am \d\d\.\d\d\.\d{4}/ });
    await expect(aufgabe).toContainText("unter dem Mindestbestand von 10.000.000,00");
    expect(await axeVerstoesse(page)).toEqual([]);
    await aufgabe.click();
    await expect(page).toHaveURL(/\/auswertungen\/liquiditaet$/);

    // Leer heißt keine Warnung: Hinweis, Linie und Aufgabe verschwinden
    await karte.getByLabel("Mindestbestand").fill("");
    await karte.getByRole("button", { name: "Speichern" }).click();
    await expect(karte.getByText("Mindestbestand entfernt.")).toBeVisible();
    await expect(page.locator(".chart .grenze")).toHaveCount(0);
    await gehe(page, "/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(UEBERSICHT_TITEL);
    await expect(page.getByText(/Kontostand unterschreitet Mindestbestand/)).toHaveCount(0);
  });

  test("die Meldung nach dem Speichern widerspricht dem Hinweis nicht, wenn danach der Horizont wechselt", async ({ page }) => {
    // Tiefpunkt in 4 Wochen als Mindestbestand: darüber, in 12 Monaten (Miete jeden Monat) darunter
    const tiefpunkt = async (horizont: string) => {
      await gehe(page, `/auswertungen/liquiditaet?horizont=${horizont}`);
      const text = await page.locator(".liq-kennzahlen .card").filter({ hasText: "Tiefpunkt" }).locator(".kpi-value").textContent();
      return (text ?? "").trim().replace(/\s*€$/, "");
    };
    const euro = (betrag: string) => Number(betrag.replace(/\./g, "").replace(",", "."));
    const imMonat = await tiefpunkt("4w");
    expect(euro(imMonat)).toBeGreaterThanOrEqual(0);
    expect(euro(await tiefpunkt("12m"))).toBeLessThan(euro(imMonat));

    await gehe(page, "/auswertungen/liquiditaet?horizont=4w");
    const karte = page.locator("section.card").filter({ has: page.getByRole("heading", { name: "Mindestbestand", exact: true }) });
    await karte.getByLabel("Mindestbestand").fill(imMonat);
    await karte.getByRole("button", { name: "Speichern" }).click();
    await expect(karte.getByRole("status")).toHaveText("Mindestbestand gespeichert. Der Kontostand bleibt im gewählten Horizont darüber.");
    const hinweis = page.getByRole("note").filter({ hasText: "Kontostand unterschreitet Mindestbestand" });
    await expect(hinweis).toHaveCount(0);

    await page.getByLabel("Horizont").selectOption("12m");
    await expect(hinweis).toBeVisible();
    await expect(karte.getByText("bleibt im gewählten Horizont darüber")).toHaveCount(0);
  });
});

/*
 * Lohn (#1381): Der Grundbestand rechnet für Jonas den laufenden Monat nur als Entwurf ab, mit Zahltag am Monatsende. Automatisch
 * zählt Lohn erst mit einer festgeschriebenen Abrechnung; der Schalter auf „An“ nimmt den Entwurf auf.
 */
test.describe("Lohn in der Vorschau", () => {
  test.describe.configure({ mode: "serial" });
  const automatisch = async (page: import("@playwright/test").Page) => {
    const karte = page.getByRole("region", { name: "Lohn in der Vorschau" });
    if ((await karte.getByLabel("Lohn in der Vorschau").inputValue()) === "auto") return;
    await karte.getByLabel("Lohn in der Vorschau").selectOption("auto");
    await karte.getByRole("button", { name: "Speichern" }).click();
    await expect(karte.getByRole("status")).toHaveText("Gespeichert. Die Vorschau rechnet ohne Löhne.");
  };
  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage({ storageState: SESSION });
    await gehe(page, "/auswertungen/liquiditaet");
    await automatisch(page);
    await page.close();
  });

  test("Entwurf zählt erst mit „An“, mit Link in den Monat der Abrechnung und zu den Beiträgen; zurück auf Automatisch", async ({ page }) => {
    // Der laufende Monat in Deutschland wie auf dem Server; die Uhr des Testprozesses steht in der CI auf UTC
    const [year, month] = currentDay().split("-").map(Number) as [number, number];
    const monat = `${new Date(Date.UTC(year, month - 1, 1)).toLocaleString("de-DE", { month: "long", timeZone: "UTC" })} ${year}`;
    await gehe(page, "/auswertungen/liquiditaet?horizont=12m");
    const karte = page.getByRole("region", { name: "Lohn in der Vorschau" });
    const wahl = karte.getByLabel("Lohn in der Vorschau");
    await expect(wahl).toHaveValue("auto");
    await expect(wahl.locator("option:checked")).toHaveText("Automatisch (jetzt aus)");
    const erster = page.getByRole("table", { name: "Liquiditätsvorschau 12 Monate" }).locator("a[aria-expanded]").first();
    await erster.click();
    const lohnLink = page.getByRole("link", { name: `Löhne ${monat}` });
    const lohn = page.locator(".liq-posten").locator(lohnLink);
    await expect(page.locator(".liq-posten")).toBeVisible();
    await expect(lohn).toHaveCount(0);

    await wahl.selectOption("an");
    await karte.getByRole("button", { name: "Speichern" }).click();
    await expect(karte.getByRole("status")).toHaveText("Gespeichert. Die Vorschau rechnet mit den Löhnen.");
    if ((await erster.getAttribute("aria-expanded")) !== "true") await erster.click();
    const zeile = page.locator(".liq-posten tr").filter({ has: lohnLink });
    await expect(zeile).toContainText("erwartet");
    await expect(zeile).toContainText("501,28");
    expect(await axeVerstoesse(page)).toEqual([]);
    await lohn.click();
    await expect(page).toHaveURL(new RegExp(`/lohn\\?jahr=${year}&monat=${month}$`));
    await expect(page.getByRole("link", { name: "Jonas Aushilfe", exact: true })).toBeVisible();

    // Die Beiträge des nächsten Monats gehen an die Minijob-Zentrale; der Posten führt in den Monat im SV-Meldeportal
    const [jahr2, monat2] = month === 12 ? [year + 1, 1] : [year, month + 1];
    const naechster = `${new Date(Date.UTC(jahr2, monat2 - 1, 1)).toLocaleString("de-DE", { month: "long", timeZone: "UTC" })} ${jahr2}`;
    await gehe(page, "/auswertungen/liquiditaet?horizont=12m");
    await page
      .getByRole("table", { name: "Liquiditätsvorschau 12 Monate" })
      .getByRole("link", { name: new RegExp(`^${naechster}`) })
      .click();
    const beitraegeLink = page.getByRole("link", { name: `Sozialversicherung ${naechster} an Minijob-Zentrale` });
    // Aus den Stammdaten gerechnet erwartet, im neuen Jahr ohne Jahreswerte fortgeschrieben geschätzt
    await expect(page.locator(".liq-posten tr").filter({ has: beitraegeLink })).toContainText(/erwartet|geschätzt/);
    await page.locator(".liq-posten").locator(beitraegeLink).click();
    await expect(page).toHaveURL(new RegExp(`/sv-meldeportal\\?jahr=${jahr2}&monat=${monat2}$`));

    await gehe(page, "/auswertungen/liquiditaet?horizont=12m");
    await automatisch(page);
    await expect(page.locator(".liq-posten a[href^='/lohn']")).toHaveCount(0);
  });
});

/*
 * Zahlungsverhalten einrechnen (#2759): Der Schalter unten auf der Seite ist ab Werk an, der Inhaber kann ihn ändern und
 * die Wahl bleibt nach dem Neuladen erhalten. Die Berechnung selbst prüfen die Postgres-Tests der Vorschau.
 */
test.describe("Zahlungsverhalten einrechnen", () => {
  test.describe.configure({ mode: "serial" });
  const karte = (page: Page) => page.locator("section.card").filter({ has: page.getByRole("heading", { name: "Zahlungsverhalten einrechnen", exact: true }) });
  const einschalten = async (page: Page) => {
    const k = karte(page);
    const wahl = k.getByLabel("Zahlungsverhalten einrechnen");
    if (await wahl.isChecked()) return;
    await wahl.check();
    await k.getByRole("button", { name: "Speichern" }).click();
    await expect(k.getByRole("status")).toHaveText("Gespeichert. Die Vorschau rechnet mit dem Zahlungsverhalten.");
  };
  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage({ storageState: SESSION });
    await gehe(page, "/auswertungen/liquiditaet");
    await einschalten(page);
    await page.close();
  });

  test("ist ab Werk an, lässt sich aus- und wieder einschalten und bleibt nach dem Neuladen erhalten", async ({ page }) => {
    await gehe(page, "/auswertungen/liquiditaet?horizont=12m");
    const k = karte(page);
    const wahl = k.getByLabel("Zahlungsverhalten einrechnen");
    await expect(wahl).toBeChecked();
    await wahl.uncheck();
    await k.getByRole("button", { name: "Speichern" }).click();
    await expect(k.getByRole("status")).toHaveText("Gespeichert. Die Vorschau rechnet zur Fälligkeit.");
    await gehe(page, "/auswertungen/liquiditaet?horizont=12m");
    await expect(karte(page).getByLabel("Zahlungsverhalten einrechnen")).not.toBeChecked();

    const k2 = karte(page);
    await k2.getByLabel("Zahlungsverhalten einrechnen").check();
    await k2.getByRole("button", { name: "Speichern" }).click();
    await expect(k2.getByRole("status")).toHaveText("Gespeichert. Die Vorschau rechnet mit dem Zahlungsverhalten.");
    await gehe(page, "/auswertungen/liquiditaet?horizont=12m");
    await expect(karte(page).getByLabel("Zahlungsverhalten einrechnen")).toBeChecked();
  });
});
