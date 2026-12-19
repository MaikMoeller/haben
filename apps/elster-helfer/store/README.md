# Store-Einträge der Erweiterung

Was Chrome Web Store, Mozilla Add-ons und Microsoft Edge Add-ons beim Einreichen von „Haben für Mein ELSTER“ fragen.
Das Hochladen selbst macht der Release-Workflow ([Erweiterung in den Stores](../../../docs/entwicklung.md#erweiterung-in-den-stores)).
Die Texte für die Prüfer stehen auf Englisch, so lesen sie alle drei Stores.

- **Name und Kurzbeschreibung:** aus `manifest.json`, wie sie sind.
- **Beschreibung:** `description.de.txt` (Hauptsprache), `description.en.txt`.
- **Datenschutzerklärung:** <https://haben.app/elster-erweiterung-datenschutz.html>
- **Website:** <https://haben.app/elster-mit-erweiterung.html>, Support über die [Issues](https://github.com/Speicherstadt/haben/issues).
- **Kategorie:** Chrome „Produktivität › Tools“, Firefox „Other“, Edge „Productivity“.
- **Bilder** in `bilder/`: drei Screenshots (1280 × 800), kleine und große Kachel (440 × 280, 1400 × 560), Logo für Edge (300 × 300); das Symbol für den Chrome Web Store (128 × 128) bringt das Paket mit. Neu erzeugt mit `bun run elster-helfer:store-bilder` (`scripts/elster-helfer/store-bilder.mjs`).
- **Kennung bei Mozilla Add-ons:** `haben-elster@haben.app` (`FIREFOX_ID` in `scripts/elster-helfer/paket.ts`).

## Single purpose (Chrome)

Fills the values that the user copied from their own Haben bookkeeping into the tax forms of Mein ELSTER (www.elster.de), so that the user can check and submit them there.

## Permission justifications (Chrome, Edge)

- **Content script on `https://www.elster.de/eportal/interpreter/eingabe/*`:** the form pages of Mein ELSTER, where the values are filled in and the panel listing them is shown. The extension runs on no other page.
- **storage:** keeps the values the user pasted into the popup in `storage.session` (memory only, cleared when the browser closes or the user clicks "Werte löschen"), and which fields were already found on the visited pages of a form.
- **Background service worker:** answers the content script: reads the values from `storage.session` and saves which fields it found; it requests no permission of its own.
- **Remote code:** none. All scripts are in the package, built with Vite and not minified.
- **Data use:** no user data is collected or transmitted. The values come from the clipboard, pasted by the user; the extension makes no network requests, not to Haben either. Chrome: tick no data type and confirm the three statements.

## Notes for the reviewer (Mozilla, and the test instructions of Chrome and Edge)

The form pages of Mein ELSTER need a login with an ELSTER certificate, which requires a German tax identification number. Without one, the popup can be tested: paste the content of [`beispiel-euer.json`](beispiel-euer.json) and click "Werte übernehmen"; the status then reads "Geladen: Anlage EÜR 2025, 5 Werte. In Mein ELSTER das Formular öffnen." What the content script does on a form page is shown in the screenshots and covered by the test `apps/web/e2e/elster-helfer-erweiterung.spec.ts`, which loads the built extension in Chromium and serves a reproduced form page at the address of Mein ELSTER.

To build the packages from the source archive (the whole repository; the extension is in `apps/elster-helfer`), with [Bun](https://bun.sh) in the version of `packageManager` in `package.json`:

```bash
bun install --frozen-lockfile
mkdir out && bun scripts/elster-helfer/paket.ts v<version> out
```

This writes `out/haben-fuer-mein-elster-chrome-<version>.zip` and `out/haben-fuer-mein-elster-firefox-<version>.zip`; they differ only in `manifest.json`.
