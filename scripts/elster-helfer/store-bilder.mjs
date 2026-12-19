// Die Bilder der Store-Einträge der Erweiterung „Haben für Mein ELSTER“ nach apps/elster-helfer/store/bilder:
//   bun run elster-helfer:store-bilder
// Baut die Erweiterung, lädt sie in Chromium (Playwright aus apps/web) und nimmt echte Oberfläche auf: das Popup mit
// den Beispielwerten aus apps/elster-helfer/store/beispiel-*.json und die Leiste, die das Inhaltsskript auf
// nachgebauten Formularseiten (store-bilder/formular-*.html, unter der Adresse von Mein ELSTER ausgeliefert) zeigt.
// Die Vorlagen in store-bilder/ setzen die Aufnahmen in die Größen der Stores: Screenshots 1280 × 800, Kacheln
// 440 × 280 und 1400 × 560, Logo für Edge 300 × 300. Erweiterungen laufen nur im vollen Chromium, nicht in der
// Headless-Shell; ohne dessen Download von Playwright PLAYWRIGHT_CHROMIUM_EXECUTABLE auf ein Chromium setzen.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const hier = path.dirname(fileURLToPath(import.meta.url));
const wurzel = path.resolve(hier, "../..");
const projekt = path.join(wurzel, "apps/elster-helfer");
const dist = path.join(projekt, "dist");
const vorlagen = path.join(hier, "store-bilder");
const ziel = path.join(projekt, "store/bilder");
const roh = mkdtempSync(path.join(tmpdir(), "haben-store-bilder-"));
// Playwright ist eine Abhängigkeit von apps/web, nicht vom Wurzelpaket
const { chromium } = createRequire(path.join(wurzel, "apps/web/package.json"))("@playwright/test");
const browser = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : { channel: "chromium" };

/** Chrome leitet die ID einer entpackten Erweiterung aus ihrem absoluten Pfad ab: SHA-256, Ziffern 0–f als a–p */
const erweiterungsId = (pfad) =>
  [...createHash("sha256").update(pfad).digest("hex").slice(0, 32)].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join("");

const beispiel = (name) => readFileSync(path.join(projekt, `store/beispiel-${name}.json`), "utf8");

/** Liefert unter https://www.elster.de die nachgebaute Formularseite aus, dazu ihr CSS und ihre Schrift */
async function formularSeite(context, datei) {
  const seite = await context.newPage();
  await seite.route("https://www.elster.de/**", (route) => {
    const name = path.basename(new URL(route.request().url()).pathname);
    if (name.endsWith(".ttf")) return route.fulfill({ path: path.join(wurzel, "packages/dokumente/fonts", name) });
    if (name.endsWith(".css")) return route.fulfill({ path: path.join(vorlagen, name) });
    return route.fulfill({ path: path.join(vorlagen, datei), contentType: "text/html; charset=utf-8" });
  });
  return seite;
}

/** Die Seite unter der Adresse von Mein ELSTER aufnehmen, so groß wie das Fenster in den Vorlagen (ohne dessen Leiste) */
async function aufnehmen(seite, adresse, name, vorher = async () => {}) {
  await seite.setViewportSize({ width: 1136, height: 558 });
  await seite.goto(`https://www.elster.de/eportal/interpreter/eingabe/${adresse}`);
  await seite.evaluate(() => document.fonts.ready);
  await vorher();
  await seite.mouse.move(0, 0);
  await seite.screenshot({ path: path.join(roh, `${name}.png`), animations: "disabled", caret: "hide" });
}

/** Klappt in der Leiste des Inhaltsskripts den Abschnitt auf, dessen Titel so beginnt */
async function aufklappen(seite, titel) {
  const leiste = seite.getByRole("complementary", { name: "Haben für Mein ELSTER" });
  await leiste.locator("summary", { hasText: titel }).click();
}

/** Füllt img[data-aufnahme] einer Vorlage mit den Aufnahmen und speichert sie in ihrer Größe (Logo mit Alphakanal) */
async function vorlage(seite, name, breite, hoehe, durchsichtig = false) {
  await seite.setViewportSize({ width: breite, height: hoehe });
  await seite.goto(`file://${path.join(vorlagen, `${name}.html`)}`);
  await seite.evaluate((ordner) => {
    for (const img of document.querySelectorAll("img[data-aufnahme]")) img.src = `file://${ordner}/${img.dataset.aufnahme}.png`;
  }, roh);
  await seite.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
  await seite.screenshot({ path: path.join(ziel, `${name}.png`), omitBackground: durchsichtig });
}

execFileSync(process.execPath, ["run", "build"], { cwd: projekt, stdio: ["ignore", "ignore", "inherit"] });
mkdirSync(ziel, { recursive: true });
const context = await chromium.launchPersistentContext("", {
  ...browser,
  headless: true,
  locale: "de-DE",
  deviceScaleFactor: 2,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, "--lang=de-DE", "--hide-scrollbars"],
});
try {
  // Ohne Werte zeigt das Inhaltsskript nichts: die Seite, bevor man im Popup einfügt
  await aufnehmen(await formularSeite(context, "formular-euer.html"), "euer-2025/betriebseinnahmen", "formular-leer");

  // Das Popup als Seite in seiner Breite (360 px und Rand), mit den eingefügten Werten der Anlage EÜR
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 384, height: 300 });
  await popup.goto(`chrome-extension://${erweiterungsId(dist)}/popup.html`);
  await popup.getByLabel("Werte aus Haben").fill(beispiel("euer"));
  await popup.getByRole("button", { name: "Werte übernehmen" }).click();
  await popup.getByText("Geladen: Anlage EÜR 2025").waitFor();
  await popup.locator("body").screenshot({ path: path.join(roh, "popup.png") });

  const euer = await formularSeite(context, "formular-euer.html");
  await aufnehmen(euer, "euer-2025/betriebseinnahmen", "formular-euer", () => aufklappen(euer, "Eingetragen"));

  // Einkommensteuer: In der Anlage S steht der Gewinn aus der Vorjahresabgabe; die Leiste meldet ihn als abweichend
  await popup.getByLabel("Werte aus Haben").fill(beispiel("est"));
  await popup.getByRole("button", { name: "Werte übernehmen" }).click();
  await popup.getByText("Geladen: Einkommensteuererklärung 2025").waitFor();
  const est = await formularSeite(context, "formular-est.html");
  await aufnehmen(est, "est-2025/anlage-s", "formular-est", () => aufklappen(est, "Abweichend"));
} finally {
  await context.close();
}

// Die Bilder in der Größe, die die Stores verlangen (CSS-Pixel bei Faktor 1). PNGs von Chromium haben ohne
// omitBackground keinen Alphakanal, den der Chrome Web Store bei Screenshots und Kacheln ablehnt
const ausgabe = await chromium.launch(browser);
try {
  const seite = await ausgabe.newPage({ deviceScaleFactor: 1 });
  for (const name of ["screenshot-1-popup", "screenshot-2-eintragen", "screenshot-3-abweichend"]) await vorlage(seite, name, 1280, 800);
  await vorlage(seite, "kachel-klein", 440, 280);
  await vorlage(seite, "kachel-gross", 1400, 560);
  await vorlage(seite, "logo", 300, 300, true);
} finally {
  await ausgabe.close();
  rmSync(roh, { recursive: true, force: true });
}
console.log("geschrieben nach", ziel);
