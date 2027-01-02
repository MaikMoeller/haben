import { expect, type Locator, type Page, test } from "@playwright/test";
import { THEMES, type ThemeId } from "../src/lib/theme.ts";
import { testStylesheet } from "./test-stylesheet.ts";
import { gehe } from "./warten.ts";

/**
 * Die Design-Variablen stehen in einer Ebene (`@layer tokens` in styles.css, DESIGN.md › Farben und Themes): Eine danach
 * geladene Datei ohne Ebene gewinnt in jeder Farbe, ohne deren Selektoren nachzubauen (#3278). Die Anmeldeseite lädt
 * styles.css auch ohne Daten.
 */
const EIGENE = {
  light: { "--accent": "#010203", "--background-color": "#fefdfc" },
  dark: { "--accent": "#fcfdfe", "--background-color": "#030201" },
} as const;
const regel = (selektor: string, werte: Record<string, string>) =>
  `${selektor} { ${Object.entries(werte)
    .map(([name, wert]) => `${name}: ${wert};`)
    .join(" ")} }`;

/** Die Anmeldeseite in Farbe und Modus; gibt das Wurzelelement zurück */
async function seiteIn(page: Page, theme: ThemeId, mode: "light" | "dark"): Promise<Locator> {
  await gehe(page, "/login");
  const html = page.locator("html");
  await html.evaluate((el, wahl) => Object.assign(el.dataset, wahl), { theme, mode });
  return html;
}

for (const { id, label } of THEMES)
  for (const mode of ["light", "dark"] as const) {
    const modus = mode === "dark" ? "dunkel" : "hell";

    test(`${label} ${modus}: color-scheme folgt dem Modus, eigenes CSS ohne Ebene setzt --accent und --background-color`, async ({ page }) => {
      const html = await seiteIn(page, id, mode);
      // Stünde `color-scheme: light` neben der Ebene, zeichnete der Browser Datumswähler und Listen auch im dunklen Modus hell
      await expect(html).toHaveCSS("color-scheme", mode);
      const werte = () =>
        html.evaluate((el, namen) => Object.fromEntries(namen.map((name) => [name, getComputedStyle(el).getPropertyValue(name)])), Object.keys(EIGENE[mode]));
      const abWerk = await werte();
      for (const [name, wert] of Object.entries(EIGENE[mode])) expect(abWerk[name], `${name} ab Werk`).not.toBe(wert);

      await testStylesheet(page, `${regel(":root", EIGENE.light)}\n${regel('[data-mode="dark"]', EIGENE.dark)}`);

      expect(await werte()).toEqual(EIGENE[mode]);
    });
  }

/** Die Farbe der Variablen als [r, g, b, Deckkraft], wie der Browser sie malt; der Text der Farbe hängt an der Engine */
const gemalt = (page: Page, namen: string[]) =>
  page.evaluate((namen) => {
    const stift = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const probe = document.body.appendChild(document.createElement("i"));
    const farben = namen.map((name) => {
      probe.style.color = `var(${name})`;
      stift.clearRect(0, 0, 1, 1);
      stift.fillStyle = getComputedStyle(probe).color;
      stift.fillRect(0, 0, 1, 1);
      return [...stift.getImageData(0, 0, 1, 1).data];
    });
    probe.remove();
    return farben;
  }, namen);

// Ein reines Rot, Grün und Blau als Akzent: Jeder Ton daraus hat dort seinen stärksten Kanal, kein Theme kommt dem nahe (#4540)
test("Nur --accent gesetzt: Überfahren, Akzentschrift und Tönungen folgen in jedem Theme", async ({ page }) => {
  const toene = ["--accent-hover", "--accent-text", "--accent-surface", "--accent-surface-subtle"];
  const html = await seiteIn(page, "wald", "light");
  for (const [kanal, farbe] of ["#ff0000", "#00ff00", "#0000ff"].entries()) {
    // Am Wurzelelement statt als <style>, den die CSP sperrt; gewinnt genauso gegen die Ebene
    await html.evaluate((el, farbe) => el.style.setProperty("--accent", farbe), farbe);
    for (const { id } of THEMES)
      for (const mode of ["light", "dark"]) {
        await html.evaluate((el, wahl) => Object.assign(el.dataset, wahl), { theme: id, mode });
        for (const [i, ton] of (await gemalt(page, toene)).entries()) {
          const andere = ton.slice(0, 3).filter((_, k) => k !== kanal);
          expect(andere[0], `${farbe} ${id} ${mode}: ${toene[i]} ${ton}`).toBe(andere[1]);
          expect(ton[kanal]! - andere[0]!, `${farbe} ${id} ${mode}: ${toene[i]} ${ton}`).toBeGreaterThan(12);
        }
      }
  }
});

test("Ein eigener Ton gewinnt gegen den aus --accent, die übrigen folgen weiter", async ({ page }) => {
  await seiteIn(page, "ozean", "dark");
  await testStylesheet(page, regel(":root", { "--accent": "#ff0000", "--accent-surface": "#010203" }));
  const [flaeche, schrift] = await gemalt(page, ["--accent-surface", "--accent-text"]);
  expect(flaeche).toEqual([1, 2, 3, 255]);
  expect(schrift).toEqual([255, 64, 64, 255]);
});

/**
 * Stellschrauben für Betreiber (#3241, #3395): Ab Werk zeichnet die Anmeldung wie vor ihnen, mit eigenem CSS greifen sie.
 * Die Vorgaben in styles.css prüft src/lib/stellschrauben.test.ts.
 */
const STELLSCHRAUBEN = {
  "--background-image": "linear-gradient(rgb(1, 2, 3), rgb(4, 5, 6)) fixed",
  "--card-shadow": "rgb(7, 8, 9) 0px 2px 4px 0px",
  "--overlay-backdrop-filter": "blur(6px)",
  "--focus-ring-color": "rgb(10, 11, 12)",
  "--tab-indicator-color": "rgb(16, 17, 18)",
  "--link-decoration-line": "none",
  "--link-decoration-color": "rgb(13, 14, 15)",
  "--card-border-color": "rgb(19, 20, 21)",
} as const;

/** Was die Stellschrauben auf der Anmeldung steuern, dazu Akzent und kleiner Schatten als Vergleich ab Werk */
async function gezeichnet(page: Page) {
  await page.keyboard.press("Shift");
  await page.locator(".auth-card .btn-primary").first().focus();
  return page.evaluate(() => {
    const karte = getComputedStyle(document.querySelector(".auth-card")!);
    const knopf = getComputedStyle(document.activeElement!);
    const menue = document.createElement("div");
    menue.className = "split-menu";
    const vergleich = document.createElement("div");
    vergleich.style.color = "var(--accent)";
    vergleich.style.boxShadow = "var(--shadow-xs)";
    vergleich.style.borderTop = "1px solid var(--border-color)";
    const reiter = document.createElement("button");
    reiter.className = "tab active";
    document.body.append(menue, vergleich, reiter);
    // Ein Link im Inhalt, einer der Navigation (setzt text-decoration selbst) und ein Anker ohne href
    const link = document.createElement("a");
    link.href = "#";
    link.textContent = "Link";
    const navLink = document.createElement("a");
    navLink.href = "#";
    navLink.className = "nav-link";
    const ohneHref = document.createElement("a");
    ohneHref.textContent = "Anker";
    // Ein Knopf im Linkstil trägt denselben Strich wie ein Link
    const linkKnopf = document.createElement("button");
    linkKnopf.className = "link-button";
    linkKnopf.textContent = "Knopf";
    document.querySelector(".auth-card")!.append(link, navLink, ohneHref, linkKnopf);
    const ab = getComputedStyle(vergleich);
    const imInhalt = getComputedStyle(link);
    const werte = {
      grund: `${getComputedStyle(document.body).backgroundImage} ${getComputedStyle(document.body).backgroundAttachment}`,
      schatten: karte.boxShadow,
      glas: getComputedStyle(menue).backdropFilter,
      karteGlas: karte.backdropFilter,
      fokus: knopf.outlineColor,
      akzent: ab.color,
      klein: ab.boxShadow,
      reiter: getComputedStyle(reiter).borderBottomColor,
      karteRand: `${karte.borderTopWidth} ${karte.borderTopStyle} ${karte.borderTopColor}`,
      linie: ab.borderTopColor,
      link: imInhalt.textDecorationLine,
      linkFarbe: imInhalt.textDecorationColor,
      linkSchrift: imInhalt.color,
      navLink: getComputedStyle(navLink).textDecorationLine,
      ohneHref: getComputedStyle(ohneHref).textDecorationLine,
      linkKnopf: getComputedStyle(linkKnopf).textDecorationLine,
      linkKnopfFarbe: getComputedStyle(linkKnopf).textDecorationColor,
      linkKnopfSchrift: getComputedStyle(linkKnopf).color,
    };
    for (const element of [menue, vergleich, reiter, link, navLink, ohneHref, linkKnopf]) element.remove();
    return werte;
  });
}

for (const mode of ["light", "dark"] as const)
  test(`${mode === "dark" ? "Dunkel" : "Hell"}: Stellschrauben ab Werk wie zuvor, mit eigenem CSS greifen sie`, async ({ page }) => {
    await seiteIn(page, "wald", mode);
    const abWerk = await gezeichnet(page);
    expect(abWerk).toMatchObject({
      grund: "none scroll",
      schatten: abWerk.klein,
      glas: "none",
      karteGlas: "none",
      fokus: abWerk.akzent,
      reiter: abWerk.akzent,
      karteRand: `1px solid ${abWerk.linie}`,
      // Wie der Browser: unterstrichen in der Farbe der Schrift, Navigation und Anker ohne href ohne Strich
      link: "underline",
      linkFarbe: abWerk.linkSchrift,
      navLink: "none",
      ohneHref: "none",
      linkKnopf: "underline",
      linkKnopfFarbe: abWerk.linkKnopfSchrift,
    });

    await testStylesheet(page, regel(":root", STELLSCHRAUBEN));

    expect(await gezeichnet(page)).toMatchObject({
      grund: STELLSCHRAUBEN["--background-image"],
      schatten: STELLSCHRAUBEN["--card-shadow"],
      glas: STELLSCHRAUBEN["--overlay-backdrop-filter"],
      // Karten bleiben ohne Glas, sonst verdeckte die nächste Karte ihre Menüs (stellschrauben.test.ts)
      karteGlas: "none",
      fokus: STELLSCHRAUBEN["--focus-ring-color"],
      reiter: STELLSCHRAUBEN["--tab-indicator-color"],
      karteRand: `1px solid ${STELLSCHRAUBEN["--card-border-color"]}`,
      link: "none",
      linkFarbe: STELLSCHRAUBEN["--link-decoration-color"],
      navLink: "none",
      ohneHref: "none",
      linkKnopf: "none",
    });
  });

// Eigener Test statt eines zweiten Stylesheets im selben: Die gleiche Adresse käme sonst womöglich aus dem Cache
test("Nur die Farbe des Strichs gesetzt: Links bleiben unterstrichen, die Navigation ohne Strich", async ({ page }) => {
  await seiteIn(page, "wald", "light");
  await testStylesheet(page, regel(":root", { "--link-decoration-color": STELLSCHRAUBEN["--link-decoration-color"] }));

  expect(await gezeichnet(page)).toMatchObject({
    link: "underline",
    linkFarbe: STELLSCHRAUBEN["--link-decoration-color"],
    navLink: "none",
    ohneHref: "none",
    linkKnopf: "underline",
    linkKnopfFarbe: STELLSCHRAUBEN["--link-decoration-color"],
  });
});
