import { expect, type Browser, type Locator, type Page, type Route, test } from "@playwright/test";
import { ANONYMOUS, currentYear, day, SESSION, YEAR } from "./daten.ts";
import { axeVerstoesse } from "./einrichtung.ts";
import { sitzungAuffrischen } from "./frische-sitzung.ts";
import { HANDY } from "./kopfzeile.ts";
import { pickOption } from "./pick-option.ts";
import { planSperre } from "./plan-sperre.ts";
import { bilder, gehe, mitServerAufrufen, serverAufrufe } from "./warten.ts";
import { kombinationen } from "./nacht.ts";

/*
 * Auswertungen › Planung (#1611): aus dem Vorschlag einen Plan für das nächste Jahr anlegen, ansehen, am Handy lesen und wieder
 * löschen. Andere Dateien buchen und legen nebenher Vorlagen an, deshalb stehen hier nur Beträge des Dauerbelegs Miete und einer
 * eigenen Buchung, die danach storniert ist; gerechnet wird in packages/core/src/bwa-plan*.test.ts und auswertungen/plan-*.test.ts.
 */

test.use({ storageState: SESSION });
test.describe.configure({ mode: "serial" });
planSperre(test, "allein");

const JAHR = YEAR + 1;
const plan = (page: Page, titel: "Plan" | "Vorschlag") => page.getByRole("table", { name: `${titel} ${JAHR}` });

async function loeschen(page: Page) {
  await page.getByRole("button", { name: "Plan löschen" }).click();
  const frage = page.getByRole("dialog", { name: `Plan ${JAHR} löschen?` });
  await mitServerAufrufen(page, () => frage.getByRole("button", { name: "Plan löschen" }).click());
}

test("Planung: Vorschlag ansehen, anlegen, nach dem Neuladen da, löschen", async ({ page }) => {
  await gehe(page, "/auswertungen");
  await page.locator(".page-head").getByRole("link", { name: "Planung" }).click();
  await expect(page).toHaveURL(new RegExp(`/auswertungen/planung\\?jahr=${currentYear()}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Planung ${currentYear()}`);

  await gehe(page, `/auswertungen/planung?jahr=${JAHR}`);
  await plan(page, "Vorschlag").getByRole("link", { name: "Raumkosten" }).click();
  const details = page.getByRole("region", { name: `Raumkosten · ${JAHR}` });
  // 500 € netto im Monat aus dem Grundbestand: Der Regler ändert daran nichts
  const miete = details.getByRole("row", { name: /Büromiete Hafenstraße/ });
  await expect(miete).toContainText("6.000,00 €");
  await page.getByLabel("Veränderung in %").fill("10");
  await mitServerAufrufen(page, () => page.getByLabel("Veränderung in %").press("Enter"));
  await expect(page).toHaveURL(/regler=1000/);
  await expect(miete).toContainText("6.000,00 €");

  await mitServerAufrufen(page, () => pickOption(page.getByRole("combobox", { name: "Verteilung auf die Monate", exact: true }), "Gleichmäßig"));
  await expect(page).toHaveURL(/verteilung=gleichmaessig/);

  await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
  await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} angelegt.` })).toBeFocused();
  try {
    await expect(page.getByText(/^Angelegt aus Buchungen vom .*, Veränderung 10 %, gleichmäßig verteilt\./)).toBeVisible();
    await gehe(page, `/auswertungen/planung?jahr=${JAHR}`);
    await expect(page.getByRole("button", { name: "Plan anlegen" })).toHaveCount(0);
    await expect(plan(page, "Plan").getByRole("rowheader", { name: /Raumkosten/ })).toContainText("Dauerbelege");
  } finally {
    await loeschen(page);
  }
  await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} gelöscht.` })).toBeFocused();
  await expect(page.getByRole("button", { name: "Plan anlegen" })).toBeVisible();
});

/**
 * Kursverlust und -gewinn, für den Plan betriebsfremd; zusammen null, damit kein Ergebnis in anderen Dateien davon abhängt.
 * Gebucht wird im Monat vor den Testdaten: Bis zum 19. Februar ist die Grundlage des Vorschlags nur das Vorjahr.
 */
async function betriebsfremdesBuchen(page: Page, text: string, aufwand: string) {
  const [jahr, monat] = day(0).split("-").map(Number) as [number, number];
  await gehe(page, "/buchungen/neu");
  const form = page.getByRole("form", { name: "Manuelle Buchung" });
  await form.getByLabel("Datum").fill(new Date(Date.UTC(jahr, monat - 2, 15)).toISOString().slice(0, 10));
  await form.getByLabel("Buchungstext").fill(text);
  await form.getByLabel("Konto Zeile 1").fill(aufwand);
  await form.getByLabel("Soll Zeile 1").fill("120,00");
  await form.getByLabel("Konto Zeile 2").fill("2660");
  await form.getByLabel("Haben Zeile 2").fill("120,00");
  await form.getByRole("button", { name: "Buchen" }).click();
  await expect(page.getByRole("row", { name: new RegExp(text) })).toBeVisible();
  return page.url();
}

/** Führt `arbeit` mit zwei Posten unter „Nicht eingeplant“ aus („Sonstiger neutraler Aufwand“ und „… Ertrag“) und storniert die Buchung danach */
async function mitBetriebsfremdem(page: Page, wofuer: string, arbeit: () => Promise<void>, aufwand = "2150") {
  // Je Test ein eigener Text: Gebuchtes und Storniertes der anderen steht im selben Journal
  const text = `Kursdifferenz für die Planung, ${wofuer}`;
  const buchung = await betriebsfremdesBuchen(page, text, aufwand);
  try {
    await arbeit();
  } finally {
    await gehe(page, buchung);
    await page
      .getByRole("row", { name: new RegExp(text) })
      .getByRole("button", { name: "Buchungszeilen anzeigen" })
      .click();
    await page.getByRole("button", { name: `${text} stornieren` }).click();
    await mitServerAufrufen(page, () => page.getByRole("dialog").getByRole("button", { name: "Stornieren" }).click());
  }
}

test("Planung: Einmaliges übernehmen und wieder ausnehmen, im Vorschlag über das Neuladen hinweg und am gespeicherten Plan", async ({ page }) => {
  const nichtEingeplant = page.getByRole("table", { name: "Nicht eingeplant" });
  const posten = nichtEingeplant.getByRole("row", { name: /^Sonstiger neutraler Aufwand/ });
  const uebernehmen = page.getByRole("button", { name: "Sonstiger neutraler Aufwand übernehmen" });
  const nichtEinplanen = page.getByRole("button", { name: "Sonstiger neutraler Aufwand nicht einplanen" });
  const meldung = (text: string) => page.getByRole("status").filter({ hasText: text });
  const zeile = (titel: "Plan" | "Vorschlag") => plan(page, titel).getByRole("row", { name: /^Zinsen und sonstige Aufwendungen/ });
  await mitBetriebsfremdem(page, "Übernehmen", async () => {
    await gehe(page, `/auswertungen/planung?jahr=${JAHR}&zeile=sonstigeAufwendungen`);
    await expect(posten).toContainText("Betriebs- oder periodenfremd");
    await expect(posten).toContainText("120,00 €");
    await expect(zeile("Vorschlag")).toHaveCount(0);

    await uebernehmen.click();
    await expect(meldung("zählt im Vorschlag jetzt mit.")).toBeVisible();
    await page.reload();
    await expect(zeile("Vorschlag")).toContainText("120,00 €");
    await expect(uebernehmen).toHaveCount(0);

    // Am Handy steht der Knopf ganz in der Karte, nicht hinter dem Rand der Tabelle
    const desktop = page.viewportSize()!;
    await page.setViewportSize(HANDY);
    const breite = async (el: Locator) => (await el.boundingBox())!.width;
    const details = page.getByRole("region", { name: `Zinsen und sonstige Aufwendungen · ${JAHR}` });
    const [zeileBreit, karteBreit] = [await breite(details.getByRole("row").filter({ has: nichtEinplanen })), await breite(details.getByRole("heading"))];
    await page.setViewportSize(desktop);
    expect(zeileBreit).toBeCloseTo(karteBreit, 0);

    await nichtEinplanen.click();
    await expect(meldung("zählt im Vorschlag nicht mehr.")).toBeVisible();
    await expect(posten).toBeVisible();
    await expect(page).not.toHaveURL(/uebernommen=/);

    // Nur die Adresse ändert sich, der Server rechnet nicht neu
    await uebernehmen.click();
    await expect(zeile("Vorschlag")).toBeVisible();
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
    await expect(meldung(`Plan ${JAHR} angelegt.`)).toBeFocused();
    try {
      await expect(zeile("Plan")).toContainText("120,00 €");
      // Der Knopf steht am Ende der Zeile, hinter dem Betrag
      await expect(page.getByRole("table", { name: "Woraus Zinsen und sonstige Aufwendungen besteht" }).locator("tbody td").last()).toContainText(
        "Nicht einplanen",
      );
      await mitServerAufrufen(page, () => nichtEinplanen.click());
      await expect(meldung("zählt im Plan nicht mehr.")).toBeVisible();
      await page.reload();
      await expect(posten).toContainText("Von Hand ausgenommen");
      await expect(zeile("Plan")).toHaveCount(0);
      await mitServerAufrufen(page, () => uebernehmen.click());
      await expect(meldung("zählt im Plan jetzt mit.")).toBeVisible();
      await expect(zeile("Plan")).toContainText("120,00 €");
    } finally {
      await loeschen(page);
    }
  });
});

const AUFWAND = "Sonstiger neutraler Aufwand";
const karte = (page: Page, titel: string) => page.locator("section").filter({ has: page.getByRole("heading", { name: titel, exact: true }) });

/** Klickt „Übernehmen“ am Aufwand: Der Fokus geht auf den Knopf daneben, und die Meldung oben holt die Seite nicht zu sich */
async function uebernehmenUndWeiter(page: Page, text: string) {
  const knoepfe = karte(page, "Nicht eingeplant").getByRole("button");
  const namen = await knoepfe.evaluateAll((alle) => alle.map((k) => k.getAttribute("aria-label")!));
  const stelle = namen.indexOf(`${AUFWAND} übernehmen`);
  await knoepfe.nth(stelle).click();
  await expect(page.getByRole("button", { name: namen[stelle + 1] ?? namen[stelle - 1]!, exact: true })).toBeFocused();
  await meldungAusserSicht(page, text);
}

async function meldungAusserSicht(page: Page, text: string) {
  const meldung = page.getByRole("status").filter({ hasText: text });
  await expect(meldung).toHaveCount(1);
  await expect(meldung).not.toBeInViewport();
}

/** Klickt den einzigen „Nicht einplanen“: Seine Karte geht mit, der Fokus geht auf die Überschrift der Tabelle */
async function ausnehmenUndWeiter(page: Page, titel: string, text: string) {
  await page.getByRole("button", { name: `${AUFWAND} nicht einplanen` }).click();
  await expect(page.getByRole("heading", { name: `${titel} ${JAHR}`, exact: true })).toBeFocused();
  await expect(page.getByRole("status").filter({ hasText: text })).toHaveCount(1);
}

/** Hält jedes Speichern an, bis man das Ergebnis aufruft */
async function haltePost(page: Page) {
  const tor = Promise.withResolvers<void>();
  await page.route("**/_serverFn/**", async (route) => {
    if (route.request().method() === "POST") await tor.promise;
    await route.continue();
  });
  return async () => tor.resolve();
}

test("Planung: Nach „Übernehmen“ und „Nicht einplanen“ geht es an derselben Stelle weiter", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 480 });
  await mitBetriebsfremdem(page, "Reihenfolge", async () => {
    await gehe(page, `/auswertungen/planung?jahr=${JAHR}&zeile=sonstigeAufwendungen`);
    await uebernehmenUndWeiter(page, `${AUFWAND} zählt im Vorschlag jetzt mit.`);
    await ausnehmenUndWeiter(page, "Vorschlag", `${AUFWAND} zählt im Vorschlag nicht mehr.`);
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
    try {
      await uebernehmenUndWeiter(page, `${AUFWAND} zählt im Plan jetzt mit.`);
      // Wer inzwischen woanders ist, bleibt dort
      const weiter = await haltePost(page);
      await page.getByRole("button", { name: `${AUFWAND} nicht einplanen` }).click();
      const bwa = page.locator(".page-head").getByRole("link", { name: "BWA" });
      await bwa.focus();
      await mitServerAufrufen(page, weiter);
      await expect(page.getByRole("button", { name: `${AUFWAND} übernehmen` })).toBeEnabled();
      await expect(bwa).toBeFocused();
      await mitServerAufrufen(page, () => page.getByRole("button", { name: `${AUFWAND} übernehmen` }).click());
      await ausnehmenUndWeiter(page, "Plan", `${AUFWAND} zählt im Plan nicht mehr.`);
    } finally {
      await loeschen(page);
    }
  });
});

test("Planung: Bleibt nach „Nicht einplanen“ nur, was feststeht, geht der Fokus auf die Überschrift der Karte", async ({ page }) => {
  const mitZinsen = async () => {
    await gehe(page, `/auswertungen/planung?jahr=${JAHR}&zeile=sonstigeAufwendungen`);
    await page.getByRole("button", { name: `${AUFWAND} übernehmen` }).click();
    await page.getByRole("button", { name: `${AUFWAND} nicht einplanen` }).click();
    await expect(page.getByRole("heading", { name: `Zinsen und sonstige Aufwendungen · ${JAHR}` })).toBeFocused();
  };
  // Zinsen (2110) zählen im Plan und lassen sich nicht einzeln ausnehmen
  await mitBetriebsfremdem(page, "Karte", () => mitBetriebsfremdem(page, "Zinsen", mitZinsen, "2110"));
});

/** Löst `knopf` mit der Tastatur aus, während der Server nichts annimmt: Der Fehler steht da, der Fokus ist wieder am Knopf */
async function scheitert(page: Page, knopf: Locator, ausloesen = () => knopf.press("Enter")) {
  const ablehnen = async (route: Route) => {
    if (route.request().method() !== "POST") return route.continue();
    // Erst mit dem nächsten Bild nimmt der Browser dem gesperrten Knopf den Fokus
    await expect(knopf).toBeDisabled();
    await bilder(page);
    await route.abort();
  };
  await page.route("**/_serverFn/**", ablehnen);
  try {
    await ausloesen();
    await expect(knopf).toBeEnabled();
    await expect(knopf).toBeFocused();
    await bilder(page);
    await expect(page.getByRole("alert")).toBeInViewport();
  } finally {
    // Sonst scheitert nach einem Fehler auch das Aufräumen, und dessen Meldung verdeckt den Fehler
    await page.unroute("**/_serverFn/**", ablehnen);
  }
}

test("Planung: Scheitert eine Aktion, bleibt der Fokus am Knopf", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 480 });
  await mitBetriebsfremdem(page, "Fehler", async () => {
    await gehe(page, `/auswertungen/planung?jahr=${JAHR}&zeile=sonstigeAufwendungen`);
    const anlegen = page.getByRole("button", { name: "Plan anlegen" });
    await page.getByRole("button", { name: `${AUFWAND} übernehmen` }).click();
    await scheitert(page, anlegen);
    await mitServerAufrufen(page, () => anlegen.click());
    // Bis nach dem Neuladen sind die Knöpfe gesperrt, ein Tastendruck ginge verloren; danach nimmt sich die Meldung den Fokus
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} angelegt.` })).toBeFocused();
    try {
      await scheitert(page, page.getByRole("button", { name: `${AUFWAND} nicht einplanen` }));
      await scheitert(page, karte(page, "Nicht eingeplant").getByRole("button").first());
      const weg = page.getByRole("button", { name: "Plan löschen" });
      await scheitert(page, weg, async () => {
        await weg.click();
        await page.getByRole("dialog").getByRole("button", { name: "Plan löschen" }).click();
      });
    } finally {
      await loeschen(page);
    }
  });
});

test("Planung: Der erste Klick nach einer neuen Veränderung zählt überall, auch unter einer alten Meldung", async ({ page }) => {
  await mitBetriebsfremdem(page, "erster Klick", async () => {
    const feld = page.getByLabel("Veränderung in %");
    /** Oben steht „Noch nicht angelegt“, im Feld eine neue Veränderung */
    const frischGetippt = async () => {
      await gehe(page, `/auswertungen/planung?jahr=${JAHR}&zeile=sonstigeAufwendungen`);
      await feld.fill("50");
      await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
      await expect(page.getByText(/^Noch nicht angelegt/)).toBeVisible();
      await feld.fill("40");
    };
    await frischGetippt();
    await page.getByRole("combobox", { name: "Verteilung auf die Monate", exact: true }).click();
    await expect.soft(page.getByRole("option", { name: "Gleichmäßig" })).toBeVisible();
    await expect(page).toHaveURL(/regler=4000/);

    await frischGetippt();
    await page.getByRole("button", { name: `${AUFWAND} übernehmen` }).click();
    await expect.soft(page.getByText(`${AUFWAND} zählt im Vorschlag jetzt mit.`)).toBeVisible();
    await expect(page).toHaveURL(/regler=4000/);

    await gehe(page, `/auswertungen/planung?jahr=${JAHR}&zeile=sonstigeAufwendungen`);
    await page.getByRole("button", { name: `${AUFWAND} übernehmen` }).click();
    await expect(page.getByText(`${AUFWAND} zählt im Vorschlag jetzt mit.`)).toBeVisible();
    await feld.fill("40");
    await page.getByRole("button", { name: `${AUFWAND} nicht einplanen` }).click();
    await expect.soft(page.getByText(`${AUFWAND} zählt im Vorschlag nicht mehr.`)).toBeVisible();
    await expect(page).toHaveURL(/regler=4000/);
  });
});

test("Planung: Die geöffnete Position ist getönt, auch in der stehenden Spalte, und beim Schließen bleibt die Seite stehen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 480 });
  await gehe(page, `/auswertungen/planung?jahr=${JAHR}`);
  const zeile = plan(page, "Vorschlag").getByRole("row", { name: /^Raumkosten/ });
  await zeile.getByRole("link").click();
  await expect(zeile).toHaveAttribute("aria-current", "true");
  const flaechen = await zeile.locator("th, td").evaluateAll((zellen) => [...new Set(zellen.map((z) => getComputedStyle(z).backgroundColor))]);
  const soft = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.background = "var(--accent-surface)";
    return getComputedStyle(probe).backgroundColor;
  });
  expect(flaechen).toEqual([soft]);

  await zeile.scrollIntoViewIfNeeded();
  const vorher = await page.evaluate(() => window.scrollY);
  expect(vorher).toBeGreaterThan(0);
  await zeile.getByRole("link").click();
  await expect(page).not.toHaveURL(/zeile=/);
  await expect(zeile).not.toHaveAttribute("aria-current");
  await bilder(page);
  await expect(zeile).toBeInViewport();
});

test("Auswertungen: „Planung“ nimmt das gewählte Jahr mit, wenn es sich planen lässt", async ({ page }) => {
  const link = page.locator(".page-head").getByRole("link", { name: "Planung" });
  await gehe(page, `/auswertungen?jahr=${JAHR}`);
  await expect(link).toHaveAttribute("href", `/auswertungen/planung?jahr=${JAHR}`);
  await gehe(page, "/auswertungen?jahr=2000");
  await expect(link).toHaveAttribute("href", "/auswertungen/planung");
});

test("Planung: Der Klick auf „Plan anlegen“ zählt auch, wenn darüber noch die Meldung vom letzten steht", async ({ page }) => {
  await gehe(page, `/auswertungen/planung?jahr=${JAHR}`);
  const feld = page.getByLabel("Veränderung in %");
  for (const [prozent, regler] of [
    ["50", "5000"],
    ["40", "4000"],
  ] as const) {
    await feld.fill(prozent);
    await page.getByRole("button", { name: "Plan anlegen" }).click();
    await expect(page).toHaveURL(new RegExp(`regler=${regler}`));
    await expect(page.getByText(/^Noch nicht angelegt/)).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Plan löschen" })).toHaveCount(0);
});

test("Planung: ungültige Veränderung meldet das Feld, der Vorschlag bleibt", async ({ page }) => {
  await gehe(page, `/auswertungen/planung?jahr=${JAHR}`);
  const feld = page.getByLabel("Veränderung in %");
  await feld.fill("-120");
  await feld.press("Enter");
  await expect(page.getByText("Trag Prozent von −100 bis 1000 ein, etwa 5 oder −10.")).toBeVisible();
  await expect(feld).toHaveAttribute("aria-invalid", "true");
  await expect(page).not.toHaveURL(/regler=/);

  // Direkt aus dem Feld auf „Plan anlegen“: Der Fokus geht zurück ins Feld, und die Vorgaben haben sich nicht geändert
  await feld.fill("-120");
  await page.getByRole("button", { name: "Plan anlegen" }).click();
  await expect(feld).toBeFocused();
  await expect(feld).toHaveAccessibleDescription(/^Trag Prozent von −100 bis 1000 ein/);
  await expect(page.getByText(/^Noch nicht angelegt/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Plan löschen" })).toHaveCount(0);
});

// Im Pull Request nur dunkel, nachts auch hell
for (const modus of kombinationen(["hell", "dunkel"] as const, (m) => m === "dunkel"))
  test(`Planung am Handy (${modus}): Monate stehen in der geöffneten Zeile, nichts ragt hinaus`, async ({ page }) => {
    await page.addInitScript((m) => localStorage.setItem("haben-modus", m), modus);
    await page.setViewportSize(HANDY);
    await gehe(page, `/auswertungen/planung?jahr=${JAHR}&zeile=raum`);
    await expect(plan(page, "Vorschlag").getByRole("columnheader", { name: "Januar" })).toHaveCount(0);
    const monate = page.getByRole("table", { name: "Je Monat" });
    await expect(monate.getByRole("rowheader")).toHaveCount(12);
    // Die Zeilen füllen die Karte, nicht nur die Box um die Tabelle: Sie ist auch dann breit, wenn die Zeilen schmal bleiben
    const breite = async (el: Locator) => (await el.boundingBox())!.width;
    const karte = await breite(page.getByRole("region", { name: `Raumkosten · ${JAHR}` }).locator("h2"));
    for (const name of ["Je Monat", "Woraus Raumkosten besteht"])
      expect(await breite(page.getByRole("table", { name }).locator("tbody tr").first()), name).toBeCloseTo(karte, 0);
    // Auch das Ergebnis hat seine Monate, die Spalten dafür fehlen am Handy
    await plan(page, "Vorschlag").getByRole("link", { name: "Ergebnis ohne Umsatzsteuer" }).click();
    await expect(page.getByRole("region", { name: `Ergebnis ohne Umsatzsteuer · ${JAHR}` }).getByRole("rowheader")).toHaveCount(12);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    expect(await axeVerstoesse(page)).toEqual([]);
  });

// Im Pull Request nur am Handy, nachts auch am Desktop
for (const [name, groesse] of kombinationen(
  [
    ["Desktop", { width: 1440, height: 900 }],
    ["Handy", HANDY],
  ] as const,
  ([name]) => name === "Handy",
))
  test(`Planung (${name}): Eine frisch getippte ungültige Veränderung führt beim ersten Klick auf „Plan anlegen“ ins Feld`, async ({ page }) => {
    await page.setViewportSize(groesse);
    await gehe(page, `/auswertungen/planung?jahr=${JAHR}`);
    const feld = page.getByLabel("Veränderung in %");
    await feld.fill("-120");
    // Schon das Drücken verlässt das Feld: Erscheint dabei der Fehler, rückt der Knopf vor dem Loslassen weg und bekommt keinen Klick
    await page.getByRole("button", { name: "Plan anlegen" }).click();
    await expect(feld).toHaveAttribute("aria-invalid", "true");
    await expect(feld).toBeFocused();
  });

/** „Nicht eingeplant“ zeigt zwei Posten, oben steht schon eine einzeilige Meldung: Die Liste rückt um eine Zeile nach, sonst nichts */
async function zweiPosten(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gehe(page, `/auswertungen/planung?jahr=${JAHR}&zeile=sonstigeAufwendungen`);
  const uebernehmen = page.getByRole("button", { name: `${AUFWAND} übernehmen` });
  await uebernehmen.click();
  await page.getByRole("button", { name: `${AUFWAND} nicht einplanen` }).click();
  await expect(page.getByRole("heading", { name: `Vorschlag ${JAHR}`, exact: true })).toBeFocused();
  return uebernehmen;
}

test("Planung: Ein Doppelklick auf „Übernehmen“ übernimmt nur diesen Posten", async ({ page }) => {
  await mitBetriebsfremdem(page, "Doppelklick", async () => {
    await (await zweiPosten(page)).dblclick({ delay: 80 });
    await expect(page.getByText(/ zählt im Vorschlag jetzt mit\.$/)).toBeVisible();
    await bilder(page, 10);
    await expect(page.getByRole("button", { name: "Sonstiger neutraler Ertrag übernehmen" })).toBeVisible();
  });
});

test("Planung: Eine gehaltene Eingabetaste auf „Übernehmen“ übernimmt nur diesen Posten", async ({ page }) => {
  await mitBetriebsfremdem(page, "gehalten", async () => {
    await (await zweiPosten(page)).focus();
    await page.keyboard.down("Enter");
    await expect(page.getByRole("button", { name: `${AUFWAND} übernehmen` })).toHaveCount(0);
    await bilder(page, 10);
    // Playwright meldet den zweiten Druck ohne Loslassen als Wiederholung (`repeat`)
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await bilder(page, 10);
    await expect(page.getByRole("button", { name: "Sonstiger neutraler Ertrag übernehmen" })).toBeVisible();
  });
});

test("Planung: „Zurück“, während der neue Vorschlag lädt, stellt auch das Feld zurück", async ({ page }) => {
  await gehe(page, `/auswertungen/planung?jahr=${JAHR}`);
  const feld = page.getByLabel("Veränderung in %");
  await feld.fill("5");
  await mitServerAufrufen(page, () => feld.press("Enter"));
  await expect(page).toHaveURL(/regler=500$/);
  const tor = Promise.withResolvers<void>();
  await page.route("**/_serverFn/**", async (route) => {
    await tor.promise;
    await route.continue().catch(() => undefined);
  });
  await feld.fill("50");
  await feld.press("Enter");
  await expect(page).toHaveURL(/regler=5000$/);
  await page.goBack();
  await expect(page).toHaveURL(/regler=500$/);
  tor.resolve();
  await bilder(page, 10);
  await expect(feld).toHaveValue("5");
});

test("Planung: Wer „Plan anlegen“ lange drückt, speichert keinen Vorschlag, der erst währenddessen kam", async ({ page }) => {
  await gehe(page, `/auswertungen/planung?jahr=${JAHR}`);
  await page.getByLabel("Veränderung in %").fill("50");
  await page.getByRole("button", { name: "Plan anlegen" }).hover();
  const aufrufe = serverAufrufe(page);
  await page.mouse.down();
  await bilder(page, 10);
  await aufrufe.fertig({ keinerNoetig: true });
  await page.mouse.up();
  await expect(page.getByText(/^Noch nicht angelegt/)).toBeVisible();
  await expect(page).toHaveURL(/regler=5000/);
  await expect(page.getByRole("button", { name: "Plan löschen" })).toHaveCount(0);
});

test("Planung: Zweimal „Zurück“, während der Vorschlag lädt, stellt das Feld auf den gezeigten Vorschlag zurück", async ({ page }) => {
  await gehe(page, `/auswertungen/planung?jahr=${JAHR}`);
  const feld = page.getByLabel("Veränderung in %");
  const tor = Promise.withResolvers<void>();
  await page.route("**/_serverFn/**", async (route) => {
    await tor.promise;
    await route.continue().catch(() => undefined);
  });
  for (const [prozent, regler] of [
    ["5", 500],
    ["50", 5000],
  ] as const) {
    await feld.fill(prozent);
    await feld.press("Enter");
    await expect(page).toHaveURL(new RegExp(`regler=${regler}$`));
  }
  await page.goBack();
  await expect(page).toHaveURL(/regler=500$/);
  await expect(feld).toHaveValue("5");
  await page.goBack();
  await expect(page).not.toHaveURL(/regler=/);
  tor.resolve();
  await bilder(page, 10);
  await expect(feld).toHaveValue("0");
});

test("Planung: „Zurück“ und gleich wieder „Vor“, während der Vorschlag lädt: Das Feld folgt dem Vorschlag", async ({ page }) => {
  await gehe(page, `/auswertungen/planung?jahr=${JAHR}`);
  const feld = page.getByLabel("Veränderung in %");
  const tor = Promise.withResolvers<void>();
  await page.route("**/_serverFn/**", async (route) => {
    await tor.promise;
    await route.continue().catch(() => undefined);
  });
  await feld.fill("50");
  await feld.press("Enter");
  await expect(page).toHaveURL(/regler=5000$/);
  await page.goBack();
  await expect(page).not.toHaveURL(/regler=/);
  await expect(feld).toHaveValue("0");
  await page.goForward();
  await expect(page).toHaveURL(/regler=5000$/);
  tor.resolve();
  await bilder(page, 10);
  await expect(feld).toHaveValue("50");
});

/** Erfundene Buchung für die Bearbeitungsfälle; gibt die Adresse und den Monat für die späteren Eingaben zurück. */
async function planBuchung(page: Page, text: string, konto: string, betrag: string) {
  const [jahr, monat] = day(0).split("-").map(Number) as [number, number];
  const datum = new Date(Date.UTC(jahr, monat - 2, 15));
  await gehe(page, "/buchungen/neu");
  const form = page.getByRole("form", { name: "Manuelle Buchung" });
  await form.getByLabel("Datum").fill(datum.toISOString().slice(0, 10));
  await form.getByLabel("Buchungstext").fill(text);
  await form.getByLabel("Konto Zeile 1").fill(konto);
  await form.getByLabel("Soll Zeile 1").fill(betrag);
  await form.getByLabel("Konto Zeile 2").fill("1890");
  await form.getByLabel("Haben Zeile 2").fill(betrag);
  await form.getByRole("button", { name: "Buchen" }).click();
  await expect(page.getByRole("row", { name: new RegExp(text) })).toBeVisible();
  return {
    url: page.url(),
    text,
    monatName: new Intl.DateTimeFormat("de-DE", { month: "long", timeZone: "UTC" }).format(datum),
  };
}

async function planBuchungStornieren(page: Page, buchung: { url: string; text: string }) {
  await gehe(page, buchung.url);
  const row = page.getByRole("row", { name: new RegExp(buchung.text) });
  const aufklappen = row.getByRole("button", { name: "Buchungszeilen anzeigen" });
  if (await aufklappen.count()) await aufklappen.click();
  const stornieren = row.getByRole("button", { name: `${buchung.text} stornieren` });
  if (!(await stornieren.count())) return;
  await stornieren.click();
  await mitServerAufrufen(page, () => page.getByRole("dialog").getByRole("button", { name: "Stornieren" }).click());
}

test("Planung: Bearbeiten mit Kostenart-Reglern, Hand-0, Quellen-Banner und geprüfter neuer Vorbelegung", async ({ page }) => {
  test.setTimeout(240_000);
  const buchungen: { url: string; text: string }[] = [];
  const adresse = `/auswertungen/planung?jahr=${JAHR}&zeile=steuernVersicherungenBeitraege`;
  try {
    const steuern = await planBuchung(page, `Plan bearbeiten Steuern ${JAHR}`, "4320", "120,00");
    buchungen.push(steuern);
    buchungen.push(await planBuchung(page, `Plan bearbeiten Versicherung ${JAHR}`, "4360", "120,00"));
    await gehe(page, adresse);
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} angelegt.` })).toBeVisible();

    const bearbeiten = page.getByRole("region", { name: "Monatswerte bearbeiten" });
    await expect(bearbeiten).toBeVisible();
    const reglerSteuern = bearbeiten.getByLabel("Veränderung Steuern vom Einkommen und Ertrag in %");
    const reglerVersicherung = bearbeiten.getByLabel("Veränderung Versicherungen und Beiträge in %");
    const monatSteuern = bearbeiten.getByLabel(`Steuern vom Einkommen und Ertrag ${steuern.monatName} ${JAHR} in €`, { exact: true });
    const monatVersicherung = bearbeiten.getByLabel(`Versicherungen und Beiträge ${steuern.monatName} ${JAHR} in €`, { exact: true });
    await expect(monatSteuern).toHaveValue("120,00");
    await expect(monatVersicherung).toHaveValue("120,00");

    // Nur die gewählte Kostenart ändert sich; feste Werte und die andere Kostenart bleiben außen vor.
    await reglerSteuern.fill("10");
    await mitServerAufrufen(page, () => reglerSteuern.press("Enter"));
    await expect(monatSteuern).toHaveValue("132,00");
    await expect(monatVersicherung).toHaveValue("120,00");
    await expect(reglerVersicherung).toHaveValue("0");
    await reglerSteuern.fill("0");
    await mitServerAufrufen(page, () => reglerSteuern.press("Enter"));
    await expect(monatSteuern).toHaveValue("120,00");

    // Eine echte 0 ist ein Hand-Wert; leer nimmt genau diesen Monat zur Vorbelegung zurück.
    await monatSteuern.fill("0");
    await mitServerAufrufen(page, () => monatSteuern.press("Enter"));
    await expect(monatSteuern).toHaveValue("0,00");
    await expect(monatSteuern.locator("xpath=../..")).toContainText("Von Hand");
    await monatSteuern.fill("");
    await mitServerAufrufen(page, () => monatSteuern.press("Enter"));
    await expect(monatSteuern).toHaveValue("120,00");
    await expect(monatSteuern.locator("xpath=../..")).not.toContainText("Von Hand");
    await monatSteuern.fill("0");
    await mitServerAufrufen(page, () => monatSteuern.press("Enter"));
    await expect(monatSteuern).toHaveValue("0,00");
    // Der ersetzte Monat zählt auch beim ursprünglichen Posten nicht mehr
    const posten = page.getByRole("table", { name: /^Woraus .* besteht$/ }).getByRole("row", { name: /^Steuern vom Einkommen und Ertrag Bisherige Buchungen/ });
    await expect(posten).toContainText("0,00 €");
    await expect(posten).not.toContainText("120,00");

    // Eine neue Quelle löst nur den Hinweis aus. Erst die sichtbare Vorschau, danach das Speichern ändert den Plan.
    buchungen.push(await planBuchung(page, `Plan bearbeiten neue Quelle ${JAHR}`, "4360", "60,00"));
    await gehe(page, adresse);
    const banner = page.getByRole("note").filter({ hasText: "Quellen haben sich seit dem Anlegen geändert" });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("unverändert");
    const bearbeitenNachQuelle = page.getByRole("region", { name: "Monatswerte bearbeiten" });
    const versicherungVorher = bearbeitenNachQuelle.getByLabel(`Versicherungen und Beiträge ${steuern.monatName} ${JAHR} in €`, { exact: true });
    await expect(versicherungVorher).toHaveValue("120,00");
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Neu vorbelegen", exact: true }).click());
    const vorschau = page.getByRole("region", { name: "Neu vorbelegen: Vorschau" });
    await expect(vorschau).toContainText("Noch nicht gespeichert");
    await expect(vorschau.getByRole("table", { name: "Änderungen in der Vorschau" })).toContainText("180,00");
    await expect(versicherungVorher).toHaveValue("120,00");
    await mitServerAufrufen(page, () => vorschau.getByRole("button", { name: "Neu vorbelegen speichern" }).click());
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} neu vorbelegt.` })).toBeVisible();
    const nachher = page.getByRole("region", { name: "Monatswerte bearbeiten" });
    await expect(nachher.getByLabel(`Versicherungen und Beiträge ${steuern.monatName} ${JAHR} in €`, { exact: true })).toHaveValue("180,00");
    const handNachher = nachher.getByLabel(`Steuern vom Einkommen und Ertrag ${steuern.monatName} ${JAHR} in €`, { exact: true });
    await expect(handNachher).toHaveValue("0,00");
    await expect(handNachher.locator("xpath=../..")).toContainText("Von Hand");
    await expect(banner).toHaveCount(0);
  } finally {
    await gehe(page, adresse);
    if (await page.getByRole("button", { name: "Plan löschen" }).count()) await loeschen(page);
    for (const buchung of buchungen.reverse()) await planBuchungStornieren(page, buchung);
  }
});

const PLAN_KANZLEI = { name: "Kanzlei Planung E2E", email: "planung-kanzlei@example.com", password: "kanzlei-passwort-e2e" };

async function planEinladungslink(owner: Page, label: string) {
  await gehe(owner, "/einstellungen?bereich=sicherheit");
  await owner.getByLabel("Bezeichnung").fill(label);
  await sitzungAuffrischen();
  await owner.getByRole("button", { name: "Einladungslink erzeugen" }).click();
  const link = owner.getByRole("textbox", { name: /Einladungslink für/ });
  await expect(link).toHaveValue(/\/einladung\//);
  return link.inputValue();
}

/** Den erfolgreichen Request des Inhabers mitlesen, um ihn mit der Sitzung der Steuerberatung zu wiederholen. */
async function planServerFnMitlesen(owner: Page, click: () => Promise<void>) {
  const gespannt = owner.waitForRequest((request) => request.url().includes("/_serverFn/") && request.method() === "POST");
  await click();
  const request = await gespannt;
  const headers = await request.allHeaders();
  for (const name of ["cookie", "host", "content-length", "origin"]) delete headers[name];
  await expect(owner.getByRole("region", { name: "Neu vorbelegen: Vorschau" })).toBeVisible();
  return { url: request.url(), headers, body: request.postData() ?? "" };
}

async function planZugangAufraeumen(owner: Page, redeemed: boolean) {
  await gehe(owner, "/einstellungen?bereich=sicherheit");
  if (!redeemed) {
    const einladung = owner.locator(".history-row", { hasText: PLAN_KANZLEI.name }).filter({ has: owner.getByRole("button", { name: "Zurückziehen" }) });
    if (await einladung.count()) await einladung.getByRole("button", { name: "Zurückziehen" }).click();
    return;
  }
  const aktionen = owner.getByRole("button", { name: `Aktionen für ${PLAN_KANZLEI.name}` });
  const row = owner.locator(".history-row", { hasText: PLAN_KANZLEI.email }).filter({ has: aktionen });
  if (!(await row.count())) return;
  await aktionen.click();
  await row.getByRole("menuitem", { name: "Entfernen" }).click();
  await mitServerAufrufen(owner, () => owner.getByRole("dialog").getByRole("button", { name: "Entfernen" }).click());
}

test("Planung: Bearbeiten bleibt der Steuerberatung ohne Banner, Felder und Live-Entwurf verboten", async ({ page: owner, browser }) => {
  test.setTimeout(240_000);
  const buchungen: { url: string; text: string }[] = [];
  const adresse = `/auswertungen/planung?jahr=${JAHR}&zeile=steuernVersicherungenBeitraege`;
  let context: Awaited<ReturnType<Browser["newContext"]>> | undefined;
  let redeemed = false;
  try {
    buchungen.push(await planBuchung(owner, `Plan Rolle Ausgang ${JAHR}`, "4360", "120,00"));
    await gehe(owner, adresse);
    await mitServerAufrufen(owner, () => owner.getByRole("button", { name: "Plan anlegen" }).click());
    buchungen.push(await planBuchung(owner, `Plan Rolle Quelle ${JAHR}`, "4360", "60,00"));
    await gehe(owner, adresse);
    await expect(owner.getByRole("note").filter({ hasText: "Quellen haben sich seit dem Anlegen geändert" })).toBeVisible();

    const url = await planEinladungslink(owner, PLAN_KANZLEI.name);
    context = await browser.newContext(ANONYMOUS);
    const stb = await context.newPage();
    await gehe(stb, url);
    await stb.getByLabel("Name").fill(PLAN_KANZLEI.name);
    await stb.getByLabel("E-Mail").fill(PLAN_KANZLEI.email);
    await stb.getByLabel("Passwort").fill(PLAN_KANZLEI.password);
    await stb.getByRole("button", { name: "Zugang anlegen" }).click();
    await stb.getByRole("link", { name: "Später" }).click();
    await stb.waitForURL(/\/steuerberatung$/);
    redeemed = true;

    await gehe(stb, adresse);
    await expect(plan(stb, "Plan")).toBeVisible();
    await expect(stb.getByRole("note").filter({ hasText: "Quellen haben sich seit dem Anlegen geändert" })).toHaveCount(0);
    await expect(stb.getByRole("region", { name: "Monatswerte bearbeiten" })).toHaveCount(0);
    await expect(stb.getByRole("button", { name: "Neu vorbelegen", exact: true })).toHaveCount(0);
    await expect(stb.getByText("Noch nicht gespeichert")).toHaveCount(0);

    await gehe(owner, adresse);
    // Derselbe Live-Vorschau-Request, den der Inhaber eben stellen durfte, wird mit ihrer Sitzung abgelehnt.
    const call = await planServerFnMitlesen(owner, () => owner.getByRole("button", { name: "Neu vorbelegen", exact: true }).click());
    const answer = await stb.evaluate(async ({ url: anfrage, headers, body }) => {
      const response = await fetch(anfrage, { method: "POST", headers, body, credentials: "include" });
      return { status: response.status, text: await response.text() };
    }, call);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("Lesezugriff");
    expect(answer.text).not.toContain("Noch nicht gespeichert");
    expect(answer.text).not.toContain('"diff"');
  } finally {
    await context?.close();
    await planZugangAufraeumen(owner, redeemed);
    await gehe(owner, adresse);
    if (await owner.getByRole("button", { name: "Plan löschen" }).count()) await loeschen(owner);
    for (const buchung of buchungen.reverse()) await planBuchungStornieren(owner, buchung);
  }
});

// Im Pull Request dunkel und am Handy, nachts alle vier Kombinationen.
for (const modus of kombinationen(["hell", "dunkel"] as const, (m) => m === "dunkel"))
  for (const [name, groesse] of kombinationen(
    [
      ["Desktop", { width: 1440, height: 900 }],
      ["Handy", HANDY],
    ] as const,
    ([gerät]) => gerät === "Handy",
  ))
    test(`Planung: Bearbeiten (${name}, ${modus}) bleibt zugänglich und ohne Seiten-Overflow`, async ({ page }) => {
      await page.addInitScript((m) => localStorage.setItem("haben-modus", m), modus);
      await page.setViewportSize(groesse);
      const adresse = `/auswertungen/planung?jahr=${JAHR}&zeile=raum`;
      await gehe(page, adresse);
      try {
        await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
        const bearbeiten = page.getByRole("region", { name: "Monatswerte bearbeiten" });
        await expect(bearbeiten).toBeVisible();
        await expect(bearbeiten.getByLabel("Veränderung Raumkosten in %")).toBeVisible();
        await expect(bearbeiten.getByLabel(`Raumkosten Januar ${JAHR} in €`, { exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        expect(await axeVerstoesse(page)).toEqual([]);
      } finally {
        if (await page.getByRole("button", { name: "Plan löschen" }).count()) await loeschen(page);
      }
    });

// Fokus und Ankündigung der Bearbeitung und der Live-Vorschau (Review-Runde 1 zu #1611, PR 6):
// DESIGN.md, Gesperrte Knöpfe — schließt eine Aktion ein Formular, geht der Fokus zurück auf den Knopf, der es geöffnet hat;
// docs/barrierefreiheit.md — verschwindet das Element mit dem Fokus, bekommt das nächste sinnvolle Element den Fokus.

/** Was den Fokus gerade hat, für die Meldungen der Fokus-Tests. */
async function aktivElement(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    return {
      tag: el?.tagName ?? null,
      ariaLabel: el?.getAttribute("aria-label"),
      text: (el?.textContent ?? "").trim().slice(0, 80),
      istBody: el === null || el === document.body,
    };
  });
}

/** Rein per Tastatur (Tab) zu einem Feld mit diesem aria-label gehen. */
async function tabZumFeld(page: Page, ariaLabel: string, max = 150) {
  for (let i = 0; i < max; i++) {
    if ((await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === ariaLabel) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Feld „${ariaLabel}“ per Tab nicht erreicht`);
}

/** Rein per Tastatur (Tab) zu einem Element gehen, das kein aria-label-Attribut trägt (Label-Verknüpfung). */
async function tabZumElement(page: Page, locator: Locator, max = 150) {
  const handle = await locator.elementHandle();
  if (!handle) throw new Error("Element nicht gefunden");
  for (let i = 0; i < max; i++) {
    if (await page.evaluate((el) => document.activeElement === el, handle)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Element per Tab nicht erreicht");
}

/** Ob der Fokus auf dem Öffner-Knopf „Neu vorbelegen“ steht. */
async function fokusAufOeffner(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    return el?.tagName === "BUTTON" && (el.textContent ?? "").trim() === "Neu vorbelegen";
  });
}

test("Planung: Nach dem Speichern eines Monatswerts mit der Tastatur bleibt der Fokus im Feld", async ({ page }) => {
  test.setTimeout(240_000);
  const buchungen: { url: string; text: string }[] = [];
  const adresse = `/auswertungen/planung?jahr=${JAHR}&zeile=steuernVersicherungenBeitraege`;
  try {
    const steuern = await planBuchung(page, `Plan Fokus Monat ${JAHR}`, "4320", "120,00");
    buchungen.push(steuern);
    await gehe(page, adresse);
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} angelegt.` })).toBeVisible();

    const label = `Steuern vom Einkommen und Ertrag ${steuern.monatName} ${JAHR} in €`;
    const feld = page.getByLabel(label, { exact: true });
    await expect(feld).toHaveValue("120,00");

    // Rein per Tastatur: mit Tab ins Feld, alles markieren, neuen Wert tippen, Enter zum Speichern.
    await tabZumFeld(page, label);
    await page.keyboard.press("Control+A");
    await page.keyboard.type("150");
    await mitServerAufrufen(page, () => page.keyboard.press("Enter"));
    await expect(page.getByRole("status").filter({ hasText: "Monatswert von Hand gespeichert." })).toBeVisible();
    // Der Neuaufbau nach dem Speichern ist abgeschlossen: gespeicherter Wert steht, Feld ist wieder frei.
    await expect(feld).toHaveValue("150,00");
    await expect(feld).toBeEnabled();

    // docs/barrierefreiheit.md: „Verschwindet das Element mit dem Fokus, bekommt das nächste sinnvolle Element den Fokus.“
    // Hier bleibt das Feld stehen; useFokusNachSperre gibt den Fokus an dasselbe Feld zurück.
    await expect
      .poll(async () => (await aktivElement(page)).ariaLabel, { message: `Fokus nach dem Speichern: ${JSON.stringify(await aktivElement(page))}` })
      .toBe(label);
  } finally {
    await gehe(page, adresse);
    if (await page.getByRole("button", { name: "Plan löschen" }).count()) await loeschen(page);
    for (const b of buchungen.reverse()) await planBuchungStornieren(page, b);
  }
});

test("Planung: Nach dem Speichern des Kostenart-Reglers mit der Tastatur bleibt der Fokus im Feld", async ({ page }) => {
  test.setTimeout(240_000);
  const buchungen: { url: string; text: string }[] = [];
  const adresse = `/auswertungen/planung?jahr=${JAHR}&zeile=steuernVersicherungenBeitraege`;
  try {
    buchungen.push(await planBuchung(page, `Plan Fokus Regler ${JAHR}`, "4320", "120,00"));
    await gehe(page, adresse);
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} angelegt.` })).toBeVisible();

    const regler = page.getByLabel("Veränderung Steuern vom Einkommen und Ertrag in %", { exact: true });
    await expect(regler).toHaveValue("0");

    await tabZumElement(page, regler);
    await page.keyboard.press("Control+A");
    await page.keyboard.type("10");
    await mitServerAufrufen(page, () => page.keyboard.press("Enter"));
    await expect(page.getByRole("status").filter({ hasText: "Veränderung 10 % gespeichert." })).toBeVisible();
    await expect(regler).toHaveValue("10");
    await expect(regler).toBeEnabled();

    const handle = await regler.elementHandle();
    await expect
      .poll(async () => page.evaluate((el) => document.activeElement === el, handle), {
        message: `Fokus nach dem Speichern: ${JSON.stringify(await aktivElement(page))}`,
      })
      .toBe(true);
  } finally {
    await gehe(page, adresse);
    if (await page.getByRole("button", { name: "Plan löschen" }).count()) await loeschen(page);
    for (const b of buchungen.reverse()) await planBuchungStornieren(page, b);
  }
});

test("Planung: Nach „Neu vorbelegen speichern“ geht der Fokus zurück auf den Knopf „Neu vorbelegen“", async ({ page }) => {
  test.setTimeout(240_000);
  const buchungen: { url: string; text: string }[] = [];
  const adresse = `/auswertungen/planung?jahr=${JAHR}&zeile=steuernVersicherungenBeitraege`;
  try {
    buchungen.push(await planBuchung(page, `Plan Fokus Speichern A ${JAHR}`, "4360", "120,00"));
    await gehe(page, adresse);
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} angelegt.` })).toBeVisible();
    buchungen.push(await planBuchung(page, `Plan Fokus Speichern B ${JAHR}`, "4360", "60,00"));
    await gehe(page, adresse);
    await expect(page.getByRole("note").filter({ hasText: "Quellen haben sich seit dem Anlegen geändert" })).toBeVisible();

    const oeffner = page.getByRole("button", { name: "Neu vorbelegen", exact: true });
    await oeffner.focus();
    await mitServerAufrufen(page, () => page.keyboard.press("Enter"));
    const vorschau = page.getByRole("region", { name: "Neu vorbelegen: Vorschau" });
    await expect(vorschau).toBeVisible();

    const speichern = vorschau.getByRole("button", { name: "Neu vorbelegen speichern" });
    await speichern.focus();
    await mitServerAufrufen(page, () => page.keyboard.press("Enter"));
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} neu vorbelegt.` })).toBeVisible();
    await expect(vorschau).toHaveCount(0);
    // Das eigene erfolgreiche Speichern löst keine Versionswarnung aus.
    await expect(page.getByRole("note").filter({ hasText: "seit der Vorschau geändert" })).toHaveCount(0);

    // DESIGN.md, Gesperrte Knöpfe: „Schließt die Aktion ein Formular, geht der Fokus zurück auf den Knopf, der es geöffnet hat.“
    await expect.poll(async () => fokusAufOeffner(page), { message: `Fokus nach dem Speichern: ${JSON.stringify(await aktivElement(page))}` }).toBe(true);
  } finally {
    await gehe(page, adresse);
    if (await page.getByRole("button", { name: "Plan löschen" }).count()) await loeschen(page);
    for (const b of buchungen.reverse()) await planBuchungStornieren(page, b);
  }
});

test("Planung: Nach „Vorschau schließen“ geht der Fokus zurück auf den Knopf „Neu vorbelegen“", async ({ page }) => {
  test.setTimeout(240_000);
  const buchungen: { url: string; text: string }[] = [];
  const adresse = `/auswertungen/planung?jahr=${JAHR}&zeile=steuernVersicherungenBeitraege`;
  try {
    buchungen.push(await planBuchung(page, `Plan Fokus Schließen A ${JAHR}`, "4360", "120,00"));
    await gehe(page, adresse);
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} angelegt.` })).toBeVisible();
    buchungen.push(await planBuchung(page, `Plan Fokus Schließen B ${JAHR}`, "4360", "60,00"));
    await gehe(page, adresse);
    await expect(page.getByRole("note").filter({ hasText: "Quellen haben sich seit dem Anlegen geändert" })).toBeVisible();

    const oeffner = page.getByRole("button", { name: "Neu vorbelegen", exact: true });
    await oeffner.focus();
    await mitServerAufrufen(page, () => page.keyboard.press("Enter"));
    const vorschau = page.getByRole("region", { name: "Neu vorbelegen: Vorschau" });
    await expect(vorschau).toBeVisible();

    const schließen = vorschau.getByRole("button", { name: "Vorschau schließen" });
    await schließen.focus();
    await page.keyboard.press("Enter");
    await expect(vorschau).toHaveCount(0);

    // Gleiches Fokus-Ziel wie nach dem Speichern: zurück auf den Öffner.
    await expect.poll(async () => fokusAufOeffner(page), { message: `Fokus nach dem Schließen: ${JSON.stringify(await aktivElement(page))}` }).toBe(true);
  } finally {
    await gehe(page, adresse);
    if (await page.getByRole("button", { name: "Plan löschen" }).count()) await loeschen(page);
    for (const b of buchungen.reverse()) await planBuchungStornieren(page, b);
  }
});

test("Planung: Die Live-Vorschau wird beim Erscheinen angekündigt (Fokus oder Status)", async ({ page }) => {
  test.setTimeout(240_000);
  const buchungen: { url: string; text: string }[] = [];
  const adresse = `/auswertungen/planung?jahr=${JAHR}&zeile=steuernVersicherungenBeitraege`;
  try {
    buchungen.push(await planBuchung(page, `Plan Fokus Status A ${JAHR}`, "4360", "120,00"));
    await gehe(page, adresse);
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} angelegt.` })).toBeVisible();
    buchungen.push(await planBuchung(page, `Plan Fokus Status B ${JAHR}`, "4360", "60,00"));
    await gehe(page, adresse);
    await expect(page.getByRole("note").filter({ hasText: "Quellen haben sich seit dem Anlegen geändert" })).toBeVisible();

    const oeffner = page.getByRole("button", { name: "Neu vorbelegen", exact: true });
    await oeffner.focus();
    await mitServerAufrufen(page, () => page.keyboard.press("Enter"));
    await expect(page.getByRole("region", { name: "Neu vorbelegen: Vorschau" })).toBeVisible();

    // WCAG 2.2 SC 4.1.3 (Status Messages, AA): Fokus in der Region oder eine Live-Region an ihr oder einem Vorfahren.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const region = document.querySelector('section[aria-labelledby="plan-neu-vorschau-titel"]');
          if (!region) return false;
          if (region.contains(document.activeElement)) return true;
          for (let el: Element | null = region; el; el = el.parentElement) {
            const rolle = el.getAttribute("role");
            const ariaLive = el.getAttribute("aria-live");
            if (ariaLive === "polite" || ariaLive === "assertive" || rolle === "status" || rolle === "alert") return true;
          }
          return false;
        }),
      )
      .toBe(true);
  } finally {
    await gehe(page, adresse);
    if (await page.getByRole("button", { name: "Plan löschen" }).count()) await loeschen(page);
    for (const b of buchungen.reverse()) await planBuchungStornieren(page, b);
  }
});

test("Planung: Im Diff der Vorschau steht der Monat mit Namen und Jahr statt als Tag datum", async ({ page }) => {
  test.setTimeout(240_000);
  const buchungen: { url: string; text: string }[] = [];
  const adresse = `/auswertungen/planung?jahr=${JAHR}&zeile=steuernVersicherungenBeitraege`;
  try {
    const quelle = await planBuchung(page, `Plan Monatsformat A ${JAHR}`, "4360", "120,00");
    buchungen.push(quelle);
    await gehe(page, adresse);
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} angelegt.` })).toBeVisible();
    buchungen.push(await planBuchung(page, `Plan Monatsformat B ${JAHR}`, "4360", "60,00"));
    await gehe(page, adresse);
    await expect(page.getByRole("note").filter({ hasText: "Quellen haben sich seit dem Anlegen geändert" })).toBeVisible();

    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Neu vorbelegen", exact: true }).click());
    const diffTabelle = page.getByRole("region", { name: "Neu vorbelegen: Vorschau" }).getByRole("table", { name: "Änderungen in der Vorschau" });
    await expect(diffTabelle).toBeVisible();

    // Wie die Bearbeitungs-Tabelle („Januar 2027“) statt formatDate („01.01.2027“).
    await expect(diffTabelle).toContainText(`${quelle.monatName} ${JAHR}`);
    await expect(diffTabelle).not.toContainText(/\d{2}\.\d{2}\.\d{4}/);
    // Review-Runde 2: Monatsname und Jahr brechen nicht auseinander (am Handy standen lange Namen zweizeilig);
    // die Zelle hält den Text zusammen, die Tabelle rollt weiterhin in ihrer ScrollBox.
    const monatsZelle = diffTabelle.getByRole("cell", { name: `${quelle.monatName} ${JAHR}`, exact: true }).first();
    await expect(monatsZelle).toHaveCSS("white-space", "nowrap");
  } finally {
    await gehe(page, adresse);
    if (await page.getByRole("button", { name: "Plan löschen" }).count()) await loeschen(page);
    for (const b of buchungen.reverse()) await planBuchungStornieren(page, b);
  }
});

test("Planung: Die Diff-Tabelle trägt ihre Beschriftung unsichtbar als zugänglichen Namen", async ({ page }) => {
  test.setTimeout(240_000);
  const buchungen: { url: string; text: string }[] = [];
  const adresse = `/auswertungen/planung?jahr=${JAHR}&zeile=steuernVersicherungenBeitraege`;
  try {
    buchungen.push(await planBuchung(page, `Plan Caption A ${JAHR}`, "4360", "120,00"));
    await gehe(page, adresse);
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} angelegt.` })).toBeVisible();
    buchungen.push(await planBuchung(page, `Plan Caption B ${JAHR}`, "4360", "60,00"));
    await gehe(page, adresse);
    await expect(page.getByRole("note").filter({ hasText: "Quellen haben sich seit dem Anlegen geändert" })).toBeVisible();

    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Neu vorbelegen", exact: true }).click());
    const vorschau = page.getByRole("region", { name: "Neu vorbelegen: Vorschau" });
    await expect(vorschau.getByRole("table", { name: "Änderungen in der Vorschau" })).toBeVisible();

    // visually-hidden wie an den Bestands-Tabellen: kein abgeschnittener oder zentrierter sichtbarer Caption-Text.
    await expect(vorschau.locator("caption")).toHaveClass(/visually-hidden/);
  } finally {
    await gehe(page, adresse);
    if (await page.getByRole("button", { name: "Plan löschen" }).count()) await loeschen(page);
    for (const b of buchungen.reverse()) await planBuchungStornieren(page, b);
  }
});

test("Planung: Wechselt die Planversion bei offener Vorschau, warnt eine Meldung und „Neu vorbelegen“ lädt neu", async ({ page }) => {
  test.setTimeout(240_000);
  const buchungen: { url: string; text: string }[] = [];
  const adresse = `/auswertungen/planung?jahr=${JAHR}&zeile=steuernVersicherungenBeitraege`;
  try {
    const quelle = await planBuchung(page, `Plan Version A ${JAHR}`, "4360", "120,00");
    buchungen.push(quelle);
    await gehe(page, adresse);
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Plan anlegen" }).click());
    await expect(page.getByRole("status").filter({ hasText: `Plan ${JAHR} angelegt.` })).toBeVisible();
    buchungen.push(await planBuchung(page, `Plan Version B ${JAHR}`, "4360", "60,00"));
    await gehe(page, adresse);
    await expect(page.getByRole("note").filter({ hasText: "Quellen haben sich seit dem Anlegen geändert" })).toBeVisible();

    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Neu vorbelegen", exact: true }).click());
    const vorschau = page.getByRole("region", { name: "Neu vorbelegen: Vorschau" });
    await expect(vorschau).toBeVisible();

    // Review-Runde 2 (N1): Die Versionswarnung erscheint in einer dauerhaft im DOM stehenden Live-Region
    // (DESIGN.md, Felder: aria-live="polite", ohne Hinweis leer; role="status" bleibt den Speichermeldungen vorbehalten).
    const liveRegion = page.locator("#plan-neu-vorbelegen-version");
    await expect(liveRegion).toHaveAttribute("aria-live", "polite");
    await expect(liveRegion).toBeEmpty();

    // Ein gespeicherter Monatswert erhöht die Version, während die Vorschau offen steht.
    const feld = page
      .getByRole("region", { name: "Monatswerte bearbeiten" })
      .getByLabel(`Versicherungen und Beiträge ${quelle.monatName} ${JAHR} in €`, { exact: true });
    await feld.fill("999");
    await mitServerAufrufen(page, () => feld.press("Enter"));
    await expect(page.getByRole("status").filter({ hasText: "Monatswert von Hand gespeichert." })).toBeVisible();

    // Die veraltete Vorschau wird nicht mehr zum Speichern angeboten, aber das verschweigt die Seite nicht.
    await expect(vorschau).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Neu vorbelegen speichern" })).toHaveCount(0);
    const warnung = page.getByRole("note").filter({ hasText: "seit der Vorschau geändert" });
    await expect(warnung).toBeVisible();
    // Dieselbe Region, die vorher leer war, trägt jetzt den Warntext.
    await expect(liveRegion).toContainText("Der Plan hat sich seit der Vorschau geändert. Lade die Vorschau neu, bevor du speicherst.");

    // Über den Öffner lässt sich die Vorschau neu laden; die Warnung verschwindet mit der frischen Vorschau.
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Neu vorbelegen", exact: true }).click());
    await expect(page.getByRole("region", { name: "Neu vorbelegen: Vorschau" })).toBeVisible();
    await expect(warnung).toHaveCount(0);
    // Mit der frischen Vorschau ist dieselbe Region wieder leer.
    await expect(liveRegion).toBeEmpty();
  } finally {
    await gehe(page, adresse);
    if (await page.getByRole("button", { name: "Plan löschen" }).count()) await loeschen(page);
    for (const b of buchungen.reverse()) await planBuchungStornieren(page, b);
  }
});
