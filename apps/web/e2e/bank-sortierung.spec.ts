import { detailabruf, direktBuchen, filterKnopf, filtern, listenabruf, serverAnhalten, umsatzWaehlen } from "./bank-panel.ts";
import { expect, type Page, test } from "@playwright/test";
import { SESSION } from "./daten.ts";
import { abgearbeitet, bilder, gehe, mitServerAufrufen, warteAufSeite } from "./warten.ts";

/**
 * Umsatzliste im Bankabgleich: Spalten sortieren (#681) und Vorschläge filtern (#932).
 * Mit den Umsätzen und der Sitzung aus dem Grundbestand (Projekt „mit-daten“); geschrieben wird nichts.
 */

test.use({ storageState: SESSION });

test("Nach dem Direktlink auf einen zugeordneten Umsatz öffnet die Hauptnavigation wieder den offenen Umsatz", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  const gebucht = page.locator(".tx-row").filter({ hasText: "Nordwerk Software GmbH" });
  const id = (await gebucht.getAttribute("id"))!.slice("tx-".length);
  // Einen zugeordneten Umsatz aus der Voranmeldung öffnen. Er steht nicht in der Liste „Offen“.
  await gehe(page, `/bank?umsatz=${id}`);
  const details = page.getByRole("region", { name: "Umsatzdetails" });
  await expect(details.getByRole("heading", { name: "Nordwerk Software GmbH" })).toBeVisible();
  await page.getByRole("navigation", { name: "Hauptnavigation" }).getByRole("link", { name: "Bank", exact: true }).click();
  await expect(page).toHaveURL(/\/bank$/);
  await expect(page.locator(".tx-row.selected")).toContainText("Rheinpixel GmbH");
  await expect(details.getByRole("heading", { name: "Rheinpixel GmbH" })).toBeVisible();
});

test("Ein Umsatzwechsel fragt nur die Details ab, die Liste bleibt", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  const offen = page.locator(".tx-row").filter({ hasText: "Rheinpixel GmbH" });
  const zugeordnet = page.locator(".tx-row").filter({ hasText: "Nordwerk Software GmbH" });
  const listenAbrufe: string[] = [];
  await page.route(listenabruf, (route) => {
    listenAbrufe.push(route.request().url());
    return route.abort();
  });
  const details = page.getByRole("region", { name: "Umsatzdetails" });
  // Per Tastatur, damit kein Überfahren anderer Zeilen etwas vorlädt
  await offen.focus();
  await mitServerAufrufen(page, () => offen.press("Enter"), { keinerNoetig: true });
  await expect(details.getByRole("heading", { name: "Rheinpixel GmbH", exact: true })).toBeVisible();
  const abfragen: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/_serverFn/")) abfragen.push(request.url());
  });
  for (const [zeile, name] of [
    [zugeordnet, "Nordwerk Software GmbH"],
    [offen, "Rheinpixel GmbH"],
    [zugeordnet, "Nordwerk Software GmbH"],
  ] as const) {
    const vorher = abfragen.length;
    await zeile.focus();
    await mitServerAufrufen(page, () => zeile.press("Enter"), { keinerNoetig: true });
    await expect(details.getByRole("heading", { name, exact: true })).toBeVisible();
    // Jeder Wechsel holt nur die Details, auch der Rückweg zum ersten Umsatz.
    expect(abfragen.length - vorher).toBe(1);
  }
  expect(abfragen.length).toBeGreaterThan(0);
  expect(listenAbrufe).toEqual([]);
});

/** Die ersten vier Umsätze unter „Alle“, der erste aus dem Loader; `gewaehlt` nennt die Stelle des markierten (-1: keiner) */
async function vierUmsaetze(page: Page) {
  await gehe(page, "/bank?filter=alle");
  const zeilen = page.locator(".tx-row");
  expect(await zeilen.count()).toBeGreaterThanOrEqual(4);
  const ids = await zeilen.evaluateAll((els) => els.slice(0, 4).map((el) => el.id.slice("tx-".length)));
  await gehe(page, `/bank?filter=alle&umsatz=${ids[0]}`);
  const gewaehlt = async () => ids.indexOf((await page.locator(".tx-row.selected").getAttribute("id"))?.slice("tx-".length) ?? "");
  await expect.poll(gewaehlt).toBe(0);
  await page.locator(`#tx-${ids[0]}`).focus();
  return { gewaehlt, zeile: (i: number) => page.locator(`#tx-${ids[i]}`) };
}

test("Review: Während ein zweiter Wechsel lädt, bleibt der zuletzt gewählte Umsatz stehen, nicht der aus dem Loader", async ({ page }) => {
  const { gewaehlt } = await vierUmsaetze(page);
  const server = await serverAnhalten(page);
  await page.keyboard.press("j");
  await expect.poll(gewaehlt).toBe(1);
  server.anhalten();
  await page.keyboard.press("j");
  await server.wartet();
  // Die Antwort zum dritten Umsatz steht aus: Markiert bleibt der zweite, nicht der erste aus dem Loader
  await expect.poll(gewaehlt, { timeout: 2_000 }).toBe(1);
  await server.freigeben();
  await expect.poll(gewaehlt).toBe(2);
});

test("Nach der Rückkehr zum ersten Umsatz bleibt dieser beim nächsten Wechsel bis zur Antwort ausgewählt", async ({ page }) => {
  const { gewaehlt, zeile } = await vierUmsaetze(page);
  const server = await serverAnhalten(page);
  await zeile(1).click();
  await expect.poll(gewaehlt).toBe(1);
  await zeile(0).click();
  await expect.poll(gewaehlt).toBe(0);
  server.anhalten();
  await zeile(2).click();
  await server.wartet();
  expect(await gewaehlt()).toBe(0);
  await server.freigeben();
  await expect.poll(gewaehlt).toBe(2);
});

test("Review: Schnelles J springt nicht hinter den zuletzt gewählten Umsatz zurück", async ({ page }) => {
  const { gewaehlt } = await vierUmsaetze(page);
  const server = await serverAnhalten(page);
  await page.keyboard.press("j");
  await expect.poll(gewaehlt).toBe(1);
  server.anhalten();
  // Zweimal J, bevor die Details des dritten Umsatzes da sind: Danach steht mindestens der dritte da, nie wieder der zweite
  await page.keyboard.press("j");
  await server.wartet();
  await page.keyboard.press("j");
  await server.freigeben();
  await expect.poll(gewaehlt).toBeGreaterThanOrEqual(2);
});

test("umsatzWaehlen wartet auf die Details: Der Router ruht schon, während das Panel noch den vorigen Umsatz zeigt", async ({ page }) => {
  const { gewaehlt, zeile } = await vierUmsaetze(page);
  const server = await serverAnhalten(page);
  server.anhalten();
  let fertig = false;
  const wahl = umsatzWaehlen(zeile(1)).then(() => {
    fertig = true;
  });
  await server.wartet();
  await warteAufSeite(page);
  await abgearbeitet(page);
  expect(await gewaehlt()).toBe(0);
  expect(fertig).toBe(false);
  await server.freigeben();
  await wahl;
  expect(await gewaehlt()).toBe(1);
});

test("Kommt die Liste erst nach dem Wechsel des Umsatzes an, bleiben der gewählte Umsatz und seine Eingaben stehen", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  const voriger = page.locator(".tx-row").filter({ hasText: "Nordwerk Software GmbH" });
  const gewaehlter = page.locator(".tx-row").filter({ hasText: "Rheinpixel GmbH" });
  const liste = await serverAnhalten(page, listenabruf);
  await umsatzWaehlen(voriger);
  // Ein zweiter Klick auf denselben Umsatz lädt die Liste neu; ihre Antwort bringt dessen Details mit
  liste.anhalten();
  await voriger.click();
  await liste.wartet();
  await umsatzWaehlen(gewaehlter);
  const panel = page.getByRole("complementary", { name: "Zuordnung" });
  await direktBuchen(panel);
  const betrag = panel.getByLabel("Betrag", { exact: true });
  await betrag.fill("12,34");
  // Zur neuen Liste holt die Seite die Details des gewählten Umsatzes noch einmal; bis dahin ist die späte Antwort verarbeitet
  await mitServerAufrufen(page, () => liste.freigeben());
  await expect(gewaehlter).toContainClass("selected");
  await expect(betrag).toHaveValue("12,34");
});

test("Bis die Details des gewählten Umsatzes da sind, bucht im Panel nichts den vorigen", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  const voriger = page.locator(".tx-row").filter({ hasText: "Rheinpixel GmbH" });
  const gewaehlter = page.locator(".tx-row").filter({ hasText: "Nordwerk Software GmbH" });
  await umsatzWaehlen(voriger);
  const buchungen: string[] = [];
  await page.route("**/_serverFn/**", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    buchungen.push(route.request().url());
    return route.abort();
  });
  const details = await serverAnhalten(page, detailabruf);
  details.anhalten();
  await gewaehlter.click();
  await details.wartet();
  // Das Panel zeigt noch den vorigen Umsatz mit seinem Vorschlag
  await expect(voriger).toContainClass("selected");
  const panel = page.getByRole("complementary", { name: "Zuordnung" });
  await expect(panel.getByRole("button", { name: "Zuordnen", exact: true })).toBeDisabled();
  // Enter ordnet sonst von überall auf der Seite zu
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Enter");
  await abgearbeitet(page);
  expect(buchungen).toEqual([]);
  await details.freigeben();
  await expect(gewaehlter).toContainClass("selected");
  await umsatzWaehlen(voriger);
  await expect(panel.getByRole("button", { name: "Zuordnen", exact: true })).toBeEnabled();
});

test("Kommt die Liste mit den Details des vorigen Umsatzes an, ist „Zuordnen“ gesperrt, bis die eigenen neu da sind", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  const voriger = page.locator(".tx-row").filter({ hasText: "Nordwerk Software GmbH" });
  const gewaehlter = page.locator(".tx-row").filter({ hasText: "Rheinpixel GmbH" });
  const zuordnen = page.getByRole("complementary", { name: "Zuordnung" }).getByRole("button", { name: "Zuordnen", exact: true });
  const liste = await serverAnhalten(page, listenabruf);
  const details = await serverAnhalten(page, detailabruf);
  await umsatzWaehlen(voriger);
  // Ein zweiter Klick auf denselben Umsatz lädt die Liste neu; ihre Antwort bringt dessen Details mit
  liste.anhalten();
  await voriger.click();
  await liste.wartet();
  await umsatzWaehlen(gewaehlter);
  await expect(zuordnen).toBeEnabled();
  details.anhalten();
  await liste.freigeben();
  await details.wartet();
  await expect(gewaehlter).toContainClass("selected");
  await expect(zuordnen).toBeDisabled();
  await details.freigeben();
  await expect(zuordnen).toBeEnabled();
});

for (const bewegung of ["no-preference", "reduce"] as const) {
  test(`Beim Wechsel des Umsatzes verblassen die Knöpfe nicht sofort (prefers-reduced-motion: ${bewegung})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: bewegung });
    await gehe(page, "/bank?filter=alle");
    await umsatzWaehlen(page.locator(".tx-row").filter({ hasText: "Rheinpixel GmbH" }));
    const details = await serverAnhalten(page, detailabruf);
    details.anhalten();
    // Deckkraft im ersten Bild, in dem der Knopf gesperrt ist
    const zuordnen = page.getByRole("complementary", { name: "Zuordnung" }).getByRole("button", { name: "Zuordnen", exact: true });
    await zuordnen.evaluate((knopf) => {
      const fenster = window as unknown as { deckkraft: Promise<string> };
      fenster.deckkraft = new Promise((fertig) =>
        new MutationObserver(() => requestAnimationFrame(() => fertig(getComputedStyle(knopf).opacity))).observe(knopf, { attributeFilter: ["disabled"] }),
      );
    });
    await page.locator(".tx-row").filter({ hasText: "Nordwerk Software GmbH" }).click();
    expect(await page.evaluate(() => (window as unknown as { deckkraft: Promise<string> }).deckkraft)).toBe("1");
    await expect(zuordnen).toHaveCSS("opacity", "0.5");
    await details.freigeben();
  });
}

test("Lädt die Liste für den gewählten Umsatz neu, gelten ihre Details ohne weiteren Abruf", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  const zeile = page.locator(".tx-row").filter({ hasText: "Nordwerk Software GmbH" });
  await umsatzWaehlen(zeile);
  const abrufe: string[] = [];
  page.on("request", (anfrage) => {
    const url = new URL(anfrage.url());
    if (listenabruf(url)) abrufe.push("Liste");
    if (detailabruf(url)) abrufe.push("Details");
  });
  await mitServerAufrufen(page, () => zeile.click());
  await mitServerAufrufen(page, () => abgearbeitet(page), { keinerNoetig: true });
  expect(abrufe).toEqual(["Liste"]);
});

test("Zurück in einer schon geladenen Liste gilt sofort deren Umsatz, nicht der aus der anderen Liste", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  const markiert = page.locator(".tx-row.selected");
  const vorauswahl = (await markiert.getAttribute("id"))!;
  // Mit dem Umsatz in der Adresse geladen, wie nach einer Buchung; der Filter nimmt ihn wieder heraus
  await gehe(page, `/bank?filter=alle&umsatz=${vorauswahl.slice("tx-".length)}`);
  await filtern(page, "Abgänge");
  await expect(markiert).toBeVisible();
  await expect(markiert).not.toHaveId(vorauswahl);
  await warteAufSeite(page);
  const server = await serverAnhalten(page);
  server.anhalten();
  await filtern(page, "Abgänge");
  await server.wartet();
  await expect(markiert).toHaveId(vorauswahl, { timeout: 2_000 });
  await server.freigeben();
});

test("Zurück in einer Liste, die für einen anderen als ihren ersten Umsatz geladen war, steht im Panel keiner der anderen Liste", async ({ page }) => {
  await gehe(page, "/bank?filter=zugeordnet");
  const zeile = page.locator(".tx-row").filter({ hasText: "Hafen Immobilien GmbH" });
  await umsatzWaehlen(zeile);
  // Ein zweiter Klick lädt die Liste für diesen Umsatz neu, wie nach einer Buchung mitten in der Liste
  await mitServerAufrufen(page, () => zeile.click());
  const panel = page.getByRole("complementary", { name: "Zuordnung" });
  await filtern(page, /^Offen · /);
  await expect(panel).toContainText("Rheinpixel GmbH");
  await warteAufSeite(page);
  const server = await serverAnhalten(page);
  server.anhalten();
  await filtern(page, "Zugeordnet");
  await server.wartet();
  await expect(zeile).toBeVisible();
  await expect(panel).not.toContainText("Rheinpixel GmbH", { timeout: 2_000 });
  await server.freigeben();
  await expect(page.locator(".tx-row.selected")).toContainText("Finanzamt Regensburg");
});

test("Schmale Umsatzliste scrollt nach Auswahl zu den Details, die Desktopliste nicht", async ({ page }) => {
  for (const [breite, hoehe] of [
    [426, 900],
    [1100, 900],
    [1101, 900],
    [1111, 1218],
    [1280, 680],
  ] as const) {
    await page.setViewportSize({ width: breite, height: hoehe });
    await gehe(page, "/bank?filter=alle");
    // Neben dem Panel rollt eine kurze Liste die Seite nicht; im niedrigen Fenster ist das Panel höher als der Platz
    if (breite > 1100 && hoehe >= 900) {
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(hoehe);
    }
    const zeile = page.locator(".tx-row").filter({ hasText: "Nordwerk Software GmbH" });
    const details = page.getByRole("region", { name: "Umsatzdetails" });
    await zeile.click();
    await expect(details.getByRole("heading", { name: "Nordwerk Software GmbH" })).toBeVisible();
    if (breite <= 1100) {
      // Auch ein erneuter Klick auf denselben Umsatz führt wieder zu den Details.
      for (const erneut of [false, true]) {
        if (erneut) {
          // Erst nach oben rollen und zwei Bilder abwarten: Rollte erst der Klick zur Zeile, stieße das sanfte Rollen der Seite
          // im selben Bild an, und Chromium ließe es gelegentlich fallen
          await page.evaluate(() => window.scrollTo(0, 0));
          await bilder(page);
          await zeile.click();
        }
        await expect
          .poll(() =>
            details.evaluate((element) => {
              const top = element.getBoundingClientRect().top;
              const kopf = document.querySelector(".page-head")!.getBoundingClientRect().bottom;
              // Eine kurze Detailkarte kann am Seitenende nicht weiter nach oben scrollen.
              const amEnde = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
              return top >= kopf && top < window.innerHeight && (top < kopf + 100 || amEnde);
            }),
          )
          .toBe(true);
      }
    } else {
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
      if (hoehe === 680) {
        // Rollt die Seite, bleibt das Panel unter dem Kopf stehen und passt ganz ins Fenster
        await page.getByRole("region", { name: "Umsätze", exact: true }).hover();
        await page.mouse.wheel(0, 500);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        const lage = await page.locator(".tx-panel").evaluate((panel) => {
          const { top, bottom } = panel.getBoundingClientRect();
          return top >= document.querySelector(".page-head")!.getBoundingClientRect().bottom && bottom <= window.innerHeight;
        });
        expect(lage, "Panel unter dem Kopf und ganz zu sehen").toBe(true);
      }
    }
  }
});

test("Ausgewählter Umsatz: Name und Betrag im Kopf, seine Angaben als Zeilen, ohne Wert keine", async ({ page }) => {
  await page.goto("/bank?filter=alle");
  const details = page.getByRole("region", { name: "Umsatzdetails" });
  for (const umsatz of [
    { name: "Nordwerk Software GmbH", betrag: "+10.852,80 €", zweck: "Rechnung Softwareentwicklung" },
    { name: "Funknetz Mobil GmbH", betrag: "−45,90 €", zweck: "Mobilfunk MF-0815" },
  ]) {
    await page.locator(".tx-row").filter({ hasText: umsatz.name }).click();
    await expect(details.getByRole("heading", { name: umsatz.name })).toBeVisible();
    await expect(details).toContainText(umsatz.betrag);
    const zeile = (name: string) => details.locator(".fact-row").filter({ has: page.getByText(name, { exact: true }) });
    await expect(zeile("Datum")).toHaveText(/^Datum\d\d\.\d\d\.\d{4}$/);
    await expect(zeile("Zweck")).toHaveText(`Zweck${umsatz.zweck}`);
    await expect(zeile("IBAN")).toHaveText("IBANDE02 1001 0010 0006 8201 01");
    // Wertstellung am selben Tag und ein Rest, den es nicht gibt, stehen nicht da
    for (const leer of ["Wertstellung", "Noch offen"]) await expect(zeile(leer)).toHaveCount(0);
  }
});

test("Spaltenköpfe sortieren die Umsatzliste, das Datum steht mit Jahr", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  const zeilen = page.locator(".tx-row");
  const ersteZeile = zeilen.first();
  await expect(ersteZeile.locator("> *").first()).toHaveText(/^\d{2}\.\d{2}\.\d{4}$/);
  await expect(page.getByRole("link", { name: "Datum aufsteigend sortieren, zurzeit absteigend sortiert" })).toHaveText("Datum ↓");

  await page.getByRole("link", { name: "Betrag absteigend sortieren" }).click();
  await expect(page).toHaveURL(/sort=betrag&dir=ab/);
  await expect(ersteZeile).toContainText("Nordwerk Software GmbH");
  await expect(ersteZeile).toContainText("+10.852,80 €");
  const betrag = page.getByRole("link", { name: "Betrag aufsteigend sortieren, zurzeit absteigend sortiert" });
  await expect(betrag).toHaveText("Betrag ↓");

  await betrag.click();
  await expect(page).toHaveURL(/sort=betrag&dir=auf/);
  await expect(ersteZeile).toContainText("Hafen Immobilien GmbH");
  await expect(page.getByRole("link", { name: "Betrag absteigend sortieren, zurzeit aufsteigend sortiert" })).toHaveText("Betrag ↑");
  // Der Filter bleibt beim Sortieren erhalten
  await expect(page).toHaveURL(/filter=alle/);

  // Nach Status, absteigend: oben steht, was zu tun ist (der offene Zahlungseingang mit Vorschlag)
  await page.getByRole("link", { name: "Status absteigend sortieren" }).click();
  await expect(page).toHaveURL(/sort=status&dir=ab/);
  await expect(ersteZeile).toContainText("Rheinpixel GmbH");
  await expect(zeilen.last()).toContainText("Zugeordnet");

  await page.getByRole("link", { name: "Gegenpartei absteigend sortieren" }).click();
  await page.getByRole("link", { name: "Gegenpartei aufsteigend sortieren, zurzeit absteigend sortiert" }).click();
  await expect(page).toHaveURL(/sort=gegenpartei&dir=auf/);
  await expect(ersteZeile).toContainText("Alpenblick Media AG");
});

test("Vorschlag zeigt nur Umsätze mit diesem Status", async ({ page }) => {
  await gehe(page, "/bank?filter=alle&sort=betrag&dir=ab");
  const rows = page.locator(".tx-row");
  await expect(rows.filter({ hasText: "Rheinpixel GmbH" })).toContainText("Vorschlag");
  await expect(rows.filter({ hasText: "Alpenblick Media AG" })).toContainText("Zugeordnet");

  await filtern(page, "Mit Vorschlag");
  await expect(filterKnopf(page)).toHaveAccessibleName(/^Filter: Mit Vorschlag · \d+$/);
  // Der Filterwechsel behält die Sortierung, wie er die Suche behält
  await expect(page).toHaveURL(/filter=vorschlag/);
  await expect(page).toHaveURL(/sort=betrag&dir=ab/);
  await expect(page.getByRole("link", { name: "Betrag aufsteigend sortieren, zurzeit absteigend sortiert" })).toHaveText("Betrag ↓");
  await expect(rows.filter({ hasText: "Rheinpixel GmbH" })).toBeVisible();
  await expect(rows.filter({ hasNotText: "Vorschlag" })).toHaveCount(0);

  await page.goto("/bank?filter=vorschlag&suche=Alpenblick");
  await expect(page.getByText("Keine Umsätze mit Vorschlag.")).toBeVisible();
});

test("Filterleiste: Suche, Filter und Zeitraum in einer Zeile, Zähler, Adresse und „Filter zurücksetzen“ (#1974)", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  const leiste = page.getByRole("search", { name: "Umsätze filtern" });
  const suche = leiste.getByRole("searchbox", { name: "Umsätze durchsuchen" });
  await expect(suche).toHaveAttribute("placeholder", "Suchen: Name, Zweck oder Betrag");
  const mitten = await Promise.all(
    [suche, filterKnopf(page), leiste.getByRole("button", { name: "Zeitraum wählen" })].map(async (e) => {
      const box = (await e.boundingBox())!;
      return { x: box.x, y: Math.round(box.y + box.height / 2) };
    }),
  );
  expect(new Set(mitten.map((m) => m.y)).size, "eine Zeile").toBe(1);
  expect(mitten.map((m) => m.x)).toEqual(mitten.map((m) => m.x).sort((a, b) => a - b));

  // Ohne Suche zeigt „Alle“ jede Zeile; der Zähler nennt dieselbe Zahl
  const zeilen = page.locator(".tx-row");
  const zaehler = leiste.getByRole("status");
  const alle = await zeilen.count();
  await expect(zaehler).toHaveText(`${alle} Umsätze`);

  await suche.fill("Rheinpixel");
  await expect(page).toHaveURL(/suche=Rheinpixel/);
  await expect(zeilen.filter({ hasNotText: "Rheinpixel" })).toHaveCount(0);
  await expect(zaehler).toHaveText(`${await zeilen.count()} von ${alle} Umsätzen`);

  // Passt nichts, führt „Filter zurücksetzen“ zum Start der Seite: „Offen“ ohne Suche
  await suche.fill("Kein solcher Umsatz");
  await expect(page.getByText("Keine Umsätze.")).toBeVisible();
  await expect(zaehler).toHaveText(`0 von ${alle} Umsätzen`);
  await page.getByRole("link", { name: "Filter zurücksetzen" }).click();
  await expect(page).not.toHaveURL(/suche=|filter=/);
  await expect(suche).toHaveValue("");
  await expect(filterKnopf(page)).toHaveAccessibleName(/^Filter: Offen · \d+$/);

  // Länger als die Suche des Servers (100 Zeichen) lässt das Feld nicht zu; vorher zeigte die Seite einen Fehler
  await suche.fill("x".repeat(101));
  await expect(suche).toHaveValue("x".repeat(100));
  await expect(page).toHaveURL(new RegExp(`suche=${"x".repeat(100)}(&|$)`));
  await expect(page.getByText("Keine Umsätze.")).toBeVisible();

  // Eine von Hand geschriebene Zahl liest der Router als Zahl; sie gilt als Suchtext, statt die Fehlerseite zu zeigen
  await gehe(page, "/bank?filter=alle&suche=2026");
  await expect(page.getByRole("heading", { name: "Bank", level: 1 })).toBeVisible();
  await expect(suche).toHaveValue("2026");
});

test("Filterleiste: Zugänge, Abgänge und Duplikatsverdacht stehen in der Adresse und gehen mit „Filter zurücksetzen“ (#2589)", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  const zeilen = page.locator(".tx-row");
  const alle = await zeilen.count();
  const zugang = /\+[\d.]+,\d{2}\s€/;

  await filtern(page, "Abgänge");
  await expect(page).toHaveURL(/bewegung=abgang/);
  await expect(filterKnopf(page)).toHaveAccessibleName(/^Filter: Alle, Abgänge · \d+$/);
  await expect.poll(() => zeilen.count()).toBeLessThan(alle);
  expect(await zeilen.count()).toBeGreaterThan(0);
  await expect(zeilen.filter({ hasText: zugang })).toHaveCount(0);

  await filtern(page, "Zugänge");
  await expect(page).toHaveURL(/bewegung=zugang/);
  await expect(filterKnopf(page)).toHaveAccessibleName(/^Filter: Alle, Zugänge · \d+$/);
  await expect(zeilen.first()).toContainText(zugang);
  await expect(zeilen.filter({ hasNotText: zugang })).toHaveCount(0);

  // Ohne Dublettenverdacht in den Beispieldaten bleibt die Liste leer; „Filter zurücksetzen“ nimmt beide Filter weg
  await filtern(page, "Duplikatsverdacht");
  await expect(page).toHaveURL(/dublette=true/);
  await expect(page.getByText("Keine Umsätze.")).toBeVisible();
  await page.getByRole("link", { name: "Filter zurücksetzen" }).click();
  await expect(page).not.toHaveURL(/bewegung=|dublette=/);
  await expect(filterKnopf(page)).toHaveAccessibleName(/^Filter: Offen · \d+$/);
});

test("Eine Suche über 100 Zeichen in der Adresse kürzt der Loader, statt die Fehlerseite zu zeigen (#1974)", async ({ page }) => {
  await gehe(page, `/bank?filter=alle&suche=${"x".repeat(101)}`);
  await expect(page.getByRole("heading", { name: "Bank", level: 1 })).toBeVisible();
  await expect(page.getByText("Keine Umsätze.")).toBeVisible();
});

test("In „Alle“ nennt das Filtermenü weiter die Zahl der offenen (#1974)", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  await filterKnopf(page).click();
  await expect(page.getByRole("menuitemradio", { name: /^Offen · \d+$/ })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("menuitemradio", { name: "Alle", exact: true })).toHaveAttribute("aria-checked", "true");
});

test("Schmal: Köpfe über ihren Spalten, Suche bleibt mit Zeitraum bedienbar, lange Menüs rollen in sich", async ({ page }) => {
  const rahmen = (auswahl: string) =>
    page
      .locator(auswahl)
      .first()
      .evaluate((e) => e.getBoundingClientRect().toJSON() as DOMRect);
  // Um 640px Kartenbreite (673px Fenster) wechselt das Raster, um 720 und 760px das des Handys
  for (const width of [320, 375, 672, 673, 700, 720, 721, 760, 761, 1101, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await gehe(page, "/bank?filter=alle");
    for (const spalte of [4, 5]) {
      const [kopf, zelle] = [await rahmen(`.tx-kopf .head > :nth-child(${spalte})`), await rahmen(`.tx-row > :nth-child(${spalte})`)];
      expect(zelle.width, `Spalte ${spalte} bei ${width}px sichtbar`).toBeGreaterThan(0);
      expect(Math.abs(kopf.right - zelle.right), `Kopf ${spalte} über seiner Spalte bei ${width}px`).toBeLessThanOrEqual(1);
    }
    const [betrag, status] = [await rahmen(".tx-row > :nth-child(4)"), await rahmen(".tx-row > :nth-child(5)")];
    const [kopfBetrag, kopfStatus] = [await rahmen(".tx-kopf .head > :nth-child(4)"), await rahmen(".tx-kopf .head > :nth-child(5)")];
    expect(kopfStatus.top >= kopfBetrag.bottom, `Köpfe stehen wie die Zeilen bei ${width}px`).toBe(status.top >= betrag.bottom);
  }

  for (const width of [320, 375, 1101]) {
    await page.setViewportSize({ width, height: 800 });
    for (const zeitraum of ["von=2026-10-01&bis=2026-12-31", "von=2026-10-15&bis=2026-12-17"]) {
      await gehe(page, `/bank?filter=alle&${zeitraum}`);
      expect((await rahmen(".tx-suche")).width, `Suche bei ${width}px`).toBeGreaterThanOrEqual(200);
      expect((await rahmen(".tx-filter-zeile .tx-menue .btn")).width, `Filter bei ${width}px`).toBeGreaterThanOrEqual(100);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    }
  }

  await page.setViewportSize({ width: 1280, height: 240 });
  await gehe(page, "/bank?filter=alle");
  await filterKnopf(page).click();
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitemcheckbox", { name: "Duplikatsverdacht" })).toBeInViewport({ ratio: 1 });
  const menue = await rahmen(".split-menu");
  expect(menue.top).toBeGreaterThanOrEqual(0);
  expect(menue.bottom).toBeLessThanOrEqual(240);
});

test("Ohne Direktlink und ohne Treffer verschwinden die Details des zugeordneten Umsatzes", async ({ page }) => {
  await gehe(page, "/bank?filter=alle");
  const gebucht = page.locator(".tx-row").filter({ hasText: "Nordwerk Software GmbH" });
  const id = (await gebucht.getAttribute("id"))!.slice("tx-".length);
  await gehe(page, `/bank?filter=offen&suche=Nordwerk&umsatz=${id}`);
  const details = page.getByRole("region", { name: "Umsatzdetails" });
  await expect(details.getByRole("heading", { name: "Nordwerk Software GmbH" })).toBeVisible();
  await expect(page.locator(".tx-row")).toHaveCount(0);
  // Dieselbe Auswahl entfernt nur den Direktlink. Die Liste enthält weiterhin keinen offenen Umsatz.
  await filtern(page, /^Offen · /);
  await expect(page).not.toHaveURL(/umsatz=/);
  await expect(page.getByText("Umsatz auswählen.", { exact: true })).toBeVisible();
  await expect(details).toHaveCount(0);
});
