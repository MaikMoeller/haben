---
title: "Entwicklung: Ende-zu-Ende-Tests mit Playwright"
description: >-
  Ende-zu-Ende-Tests mit Playwright schreiben und ausführen, mit vorab übersetztem Server, Laufzeiten und den
  Bildern für README und Doku.
# Für Entwickler: nicht in der Suche der Website (entwicklung-befehle.md, „Navigation und Suche“)
search:
  exclude: true
---

# Ende-zu-Ende-Tests mit Playwright

```sh
createdb haben_e2e            # einmalig; der Name muss auf „e2e“ enden, die Datenbank wird bei jedem Lauf geleert
E2E_DATABASE_URL=postgres://haben@localhost:5432/haben_e2e bun run e2e
bun run e2e barrierefreiheit  # eine Datei
```

Playwright startet selbst die Server ab Port 3100 (`E2E_PORT`), alle gleichzeitig (`e2e/server-gleichzeitig.ts`); vorher leert `e2e/vorbereiten.ts` die Datenbanken aller und spielt die Migrationen ein, mehrere gleichzeitig; lokal ist das der Entwicklungsserver, in der CI der gebaute (`E2E_SERVER_COMMAND`).

Die Datenbanken der eigenen Durchläufe legt `e2e/reset-db.ts` neben der genannten an; dafür braucht der Benutzer `CREATEDB`. Am Ende löscht Playwright sie samt den Abzügen wieder, die von Hand angelegte bleibt ([Aufräumen](entwicklung-tests.md#tests-mit-postgres)). Mit `HABEN_TEST_DB_BEHALTEN=1` bleiben alle stehen, etwa um einen Abschnitt danach mit `--no-deps` aus dem vorhandenen Abzug zu wiederholen. Chromium kommt einmalig mit `bun --bun playwright install chromium` in `apps/web`, oder ein vorhandenes über `PLAYWRIGHT_CHROMIUM_EXECUTABLE`.

Für den vollständigen Browserlauf mit getrennten App-Rollen braucht die eigene Testinstanz `max_connections=400`; die CI setzt dies bei der Initialisierung. Jeder Durchlauf startet einen eigenen Server mit bis zu elf Verbindungen (Pool und Sperre), dazu kommen zusätzliche Server für Beenden, verzögerte Anfragen und viele Firmen. Diese Einstellung betrifft nur die Testdatenbank.

Die Tests sind auf Projekte in `apps/web/playwright.config.ts` verteilt; was eine Datei prüft, steht in ihrem Kopf:

- **`ablauf`** (`app.spec.ts`) spielt den Betrieb in einer leeren Datenbank Schritt für Schritt über die Oberfläche durch, mit eigenem Server.
- **`grundbestand`** legt dieselben Daten über die Server-Module an, in Sekunden statt Minuten (`e2e/grundbestand/`), und speichert die Sitzung. Ändert `app.spec.ts` oder ein Abschnitt `ablauf-*.spec.ts`, was `mit-daten` vorfindet, zieht `e2e/grundbestand/` mit.
- **`mit-daten`** liest mit diesen Daten und dieser Sitzung, in fünf Projekten `mit-daten` bis `mit-daten-5`, auf die `e2e/zuschnitt.ts` die Dateien aus `MIT_DATEN_DATEIEN` nach Dauer verteilt; fest in `mit-daten` bleiben `barrierefreiheit.spec.ts` ([Barrierefreiheit und Tastatur](barrierefreiheit.md#wie-das-geprüft-wird)), `csp.spec.ts` und `zz-doku-screenshots.spec.ts`. Darunter auch `seiten.spec.ts` (jede Seite am Desktop und am Handy). Playwright startet `grundbestand` mit, auch wenn nur eine dieser Dateien laufen soll.
- **Eigene Durchläufe** mit eigenem Server und eigener Datenbank für Themen, die eigene Daten brauchen, etwa eine GmbH oder eine festgeschriebene Erklärung. Ein langer Strang von Tests, die nacheinander laufen, weil sie dieselbe Einstellung ändern, wird nach Thema in mehrere Durchläufe geteilt, wie `gestaltung-*.spec.ts`. Ports und Datenbanken stehen in `e2e/durchlaeufe.ts`.
- **Abschnitte** eines langen Durchlaufs laufen parallel, jeder mit eigenem Server und eigener Datenbank; innerhalb eines Abschnitts bleibt die Reihenfolge seriell. So sind `belege-steuern`, `rechnungen`, `gmbh` und `ablauf` (`app.spec.ts`) in `belege-steuern-*.spec.ts`, `rechnungen-*.spec.ts`, `gmbh-*.spec.ts` und `ablauf-*.spec.ts` geteilt.
  - Der Durchlauf richtet sich ein und sichert den Stand danach mit `abzugSichern("<durchlauf>", page.context())`; jeder Abschnitt spielt ihn im `beforeAll` mit `abzugEinspielen("<durchlauf>", "<abschnitt>")` in seine Datenbank ein und meldet sich mit der zurückgegebenen Sitzung an (`durchlaufSeite(browser, sitzung)`).
  - Ein Abschnitt steht in `DURCHLAEUFE` und mit seinem Durchlauf in `ABZUG_AUS`; ein Teil der CI mit dem Abschnitt führt den Durchlauf mit aus.
  - Ein Durchlauf kann einen zweiten Stand sichern, `abzugSichern("<durchlauf>", page.context(), "<stand>")`, den Abschnitte mit `abzugEinspielen("<durchlauf>", "<abschnitt>", "<stand>")` übernehmen, etwa `gmbh` für `gmbh-geschaeftsbrief` und `gmbh-abschluss`.

      Die Tests vor dem zweiten Stand verlängern den Durchlauf. Das lohnt sich, solange er nicht länger braucht als der längste Durchlauf ohne Abschnitte in seinem Teil der CI: Alle Abschnitte beginnen erst, wenn diese fertig sind (`e2e/zuschnitt.ts`).
- **`ohne-daten`** für Tests, die keine Daten brauchen.

Ein neuer Test gehört in den Durchlauf seines Themas; zu `mit-daten` nur, wenn er dessen Daten braucht, neue Daten dafür in `e2e/grundbestand/`. Er wartet auf Ereignisse (`e2e/warten.ts`), nie eine feste Zeit (`waitForTimeout`) und nie auf `networkidle` (500 ms Pause nach jeder letzten Anfrage):

- auf die Hydrierung: `gehe`, `warteAufHydrierung`
- nach einer Navigation im Browser auf die geladene Seite: `warteAufSeite`
- nach dem Klick auf einen Bankumsatz, bis er im Panel steht: `umsatzWaehlen` in `e2e/bank-panel.ts`
- nach Speichern oder Buchen auf die Server-Functions: `mitServerAufrufen`
- nach dem Aufklappen eines `EinklappAbschnitt`, bis sein Inhalt ganz aufgeglitten ist: `aufgeklappt`
- nach einem Wechsel der Fensterbreite ganz nach unten rollen, bis die Seite dort stehen bleibt: `ganzNachUnten`
- auf eine Antwort des Servers: `page.waitForResponse`
- auf das, was die Seite danach zeigt: Assertionen wie `toBeVisible`, `expect.poll`
- auf Zeit, die in der App vergehen muss: `page.clock`

Soll etwas nicht passieren, erst das auslösende Ereignis abwarten, dann prüfen.

Was ein Test bucht, datiert er mit `day()` und `YEAR` aus `e2e/daten.ts`. Bis zum 19. Februar ist `day(0)` der 20. Dezember und `YEAR` das Vorjahr, Seiten öffnen aber im laufenden Jahr: Die Adresse bekommt deshalb `?jahr=${YEAR}`. Was Haben ab heute rechnet, etwa Fälligkeit, Kündigungsfristen und wiederkehrende Termine (versäumte holt es nach), datiert auch der Test mit `currentDay()`.

Startet ein Test selbst einen Server (wie `beenden.spec.ts`), nimmt er `starteEigenenServer` und `warteAufServer` aus `e2e/eigener-server.ts`: Endet der Server vorzeitig, scheitert das Warten sofort mit Exit-Code und Ausgabe.

Den Service Worker der App blockieren `playwright.config.ts` und `playwright.sso-only.config.ts`, weil `page.route` Anfragen nicht sieht, die er abfängt; eine Spec, die ihn selbst prüft, erlaubt ihn mit `test.use({ serviceWorkers: "allow" })` wie `bb-import.spec.ts`.

In der CI laufen die Kernprojekte im Job `e2e-teil` in so vielen Teilen, wie seine Matrix Zahlen hat, alle gleichzeitig; jeder baut die App selbst, die mit `mit-daten` legen vorher den Grundbestand an.

`e2e/zuschnitt.ts` verteilt die Projekte nach den [gemessenen Laufzeiten](#laufzeiten-der-tests) so, dass die Teile ähnlich lange brauchen. Dabei rechnet es mit, dass Playwright die Projekte mit Abhängigkeit (Abschnitte, `mit-daten`) erst startet, wenn alle ohne fertig sind, und dass jeder Server beim Start Zeit kostet.

Ein Teil mit Abschnitten von `rechnungen` oder `belege-steuern` hat nur die einer Familie samt ihrem Durchlauf; neben anderen Servern brauchten die langen Abschnitte bis zum Vierfachen. Die wenigen Abschnitte von `gmbh` und `ablauf` laufen bei den übrigen Durchläufen, ihr Durchlauf nur im Teil mit ihnen. `playwright.config.ts` ordnet die Projekte nach Dauer, damit das längste zuerst beginnt.

`E2E_TEIL=<k>/<n> bun run e2e` startet nur die Projekte und Server des k-ten von n Teilen, `E2E_TEIL=<name>` einen Teil aus `NACHTLAUF_TEILE` (`barrierefreiheit-voll`, `handy-webkit`); ohne die Variable läuft alles. `--project` (etwa `bun run e2e --project=rechnungen-kontakte`) startet nur die Server der genannten Projekte und ihrer Abhängigkeiten; eine Datei allein (`bun run e2e barrierefreiheit`) startet alle.

`e2e-sso` und `e2e-webkit` (`handy-webkit`, ebenfalls mit dem Grundbestand) laufen im Pull Request nur bei passenden Änderungen (`changes` in `ci.yml`); `e2e-sso` läuft ebenso auf `main`, dazu jede Nacht und im Release.

Die vollständige Seitenmatrix von `barrierefreiheit.spec.ts` (`E2E_VOLL=1`), `handy-webkit`, `search-messung.test.ts` und alle Teile samt SSO gegen den [vorab übersetzten Server](#vorab-übersetzter-server) (`e2e-aot`) prüft der Workflow `ci-voll.yml` jede Nacht auf `main` und vor jedem Release (`release.yml`).

Prüft ein Test dasselbe je Gerät, in hell und dunkel oder in mehreren Formularen, läuft im Pull Request nur eine Auswahl: `kombinationen()` aus `e2e/nacht.ts` lässt mit `E2E_NACHT=1` (`ci-voll.yml`) alle laufen. Jedes Gerät kommt auch im Pull Request vor, hell und dunkel überall dort, wo die Farben etwas ändern können. Rechenregeln, Texte und Sperrgründe prüft Vitest, der Browser nur Bedienung, Darstellung und Zusammenspiel.

- **Neue Dateien, Durchläufe und Teile:** Eine neue Datei für `mit-daten` kommt in `MIT_DATEN_DATEIEN`, ein neuer Durchlauf in `DURCHLAEUFE`; verteilt werden sie von selbst.

    Liegt die Schätzung eines Teils mehr als 5 % über 6:30 Minuten oder, wenn die länger ist, über der längsten Einheit allein, schlägt `e2e-teile.test.ts` fehl: dann eine Zahl mehr in die Matrix von `e2e-teil` in `ci.yml` und von `e2e-aot` in `ci-voll.yml` (dort auch die Gesamtzahl in `E2E_TEIL`) oder das längste Projekt teilen.
- **Ziel:** jeder E2E-Job in `ci.yml` unter 6:30 Minuten; ab 6 Minuten warnt der Lauf. Mehr Teile kosten Runner, die sich die ganze Organisation teilt, und machen den Lauf kaum schneller. Ein Teil ist nie kürzer als sein längstes Projekt (ein Abschnitt samt seinem Durchlauf), denn ein Durchlauf oder Abschnitt läuft seriell auf einem Worker.

    Jedes Projekt hat deshalb eine Grenze: 4 Minuten, für heute schon längere Projekte der Wert in `DAUER_AUSNAHMEN` (`e2e/dauern.ts`). Für die Gruppen von „mit-daten“ gilt das Budget des Teils, weil ihre Tests auf allen Workern nebeneinander laufen. Darüber warnt der Job; rot wird er erst, wenn ein Projekt allein länger braucht als das Budget des Teils. Dauern und Grenzen stehen in der Zusammenfassung des Jobs. Abhilfe: eine serielle Spec in Abschnitte teilen, die vom Abzug beginnen (wie `belege-steuern`, `ABZUG_AUS`). Eine Ausnahme wird nur kleiner, eine neue ist keine Abhilfe.
- **Bericht und Traces** hängen als Artefakt `e2e-bericht-teil-<teil>` (`ci.yml`) bzw. `e2e-bericht-barrierefreiheit-voll`, `e2e-bericht-aot-<teil>` und `e2e-bericht-handy-webkit` (`ci-voll.yml`) am Lauf.

## Vorab übersetzter Server

Das Image enthält den Server ein zweites Mal, vorab in Maschinencode übersetzt ([Bun, AOT](https://bun.com/docs/compiler/aot)); mit `HABEN_AOT=ja` startet ihn der Entrypoint. `scripts/container/aot.ts` baut ihn aus `apps/web/.output`. Für die Ende-zu-Ende-Tests kommt `e2e/aot-vorab.ts` hinein. Sie lädt vor der App, was beim normalen Server `--preload` lädt:

```sh
bun run build && bun scripts/container/aot.ts --vorab apps/web/e2e/aot-vorab.ts
E2E_SERVER_COMMAND="bun --aot-program-file .output/haben-server.aot" bun run e2e --project=<projekt>
```

Liest der Server eine Datei neben sich, muss sie in `assets` in `aot.ts` stehen, sonst fehlt sie nur in diesem Programm.

## Laufzeiten der Tests

Die CI verteilt Vitest-Dateien und E2E-Projekte nach ihrer Dauer in grünen Läufen: `scripts/ci/vitest-laufzeiten.json` und `apps/web/e2e/laufzeiten.json`.

- `bun scripts/ci/laufzeiten.ts` liest sie mit `gh` aus den Logs der letzten drei grünen Läufe auf `main` neu, `bun scripts/ci/laufzeiten.ts <run-id> …` aus bestimmten. Je Test zählt der langsamste Lauf, weil die Dauer je nach Runner schwankt.
- Neu messen lohnt, wenn Teile auseinanderlaufen (die Zusammenfassung des Jobs zeigt die Dauer jedes Teils) oder viele Tests dazugekommen sind; eine Datei oder ein Projekt ohne Messung bekommt bis dahin eine Schätzung.
- Reicht das nicht, bekommt die Matrix von `test-teil` in `ci.yml` eine Zahl mehr. Ein Teil ist nie kürzer als seine längste Datei, denn eine Datei läuft auf einem Worker.

Die E2E-Jobs der CI mit Chromium laufen im Image `ghcr.io/speicherstadt/haben-ci` (`.github/ci-image/Containerfile`: Ubuntu mit Chromium samt Systembibliotheken, Bun und `psql`); die mit WebKit laufen ohne Container. Der Tag besteht aus der Playwright-Version und einem Hash über Containerfile und Bun-Version (`.github/ci-image/tag.sh`).

Der Workflow `ci-image.yml` baut es nach einer Änderung daran auf `main` oder von Hand; bis dahin, also auch im Pull Request, der Playwright oder Bun hebt, laufen die Jobs ohne Container und holen Browser und Pakete selbst.

## Bilder für README und Doku

Die Bilder in README und Doku (`docs/screenshot-*.png`) nimmt `e2e/zz-doku-screenshots.spec.ts` mit dem Grundbestand auf; `bun run docs:screenshots` startet nur diese Datei und den Grundbestand, nicht die ganze Suite. Ohne `DOKU_SCREENSHOTS=1` überspringt sich die Spec, die CI wird also nicht langsamer.

Jedes Bild entsteht in Wald hell und dunkel (`screenshot-<name>-dunkel.png`), die Stationen der Startseite zusätzlich in Handybreite (`screenshot-<name>-mobil.png`, die Übersicht als `screenshot-mobil.png`), ohne Rahmen im Bild: Kante und Schatten setzt die Doku per CSS, und Webseiten mit eigenem CSS (speicherstadt.org, teufel-it.de) nehmen die Bilder, wie sie sind.

Die README wählt per `<picture>` und `prefers-color-scheme`, die Doku per `#only-light` und `#only-dark`. Die Hinweise zur Einrichtung von ERiC und Hersteller-ID blendet die Spec aus, damit die Bilder Haben eingerichtet zeigen.

```sh
E2E_DATABASE_URL=postgres://haben@localhost:5432/haben_e2e bun run docs:screenshots
```

Der Workflow **Update screenshots** läuft nach jedem erfolgreichen Release von selbst, wenn sich seit den letzten Bildern etwas in `apps/web`, `packages` oder den Skripten für Vorschaubild und Hero geändert hat: Er nimmt die Bilder im Playwright-Image auf und committet, was sich geändert hat.

Zwischendurch, etwa auf einem Branch, startet man ihn von Hand (Actions › Run workflow); dann macht er immer Bilder.
