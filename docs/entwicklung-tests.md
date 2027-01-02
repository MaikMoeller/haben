---
title: "Entwicklung: Tests mit Vitest, Postgres und ERiC"
description: >-
  Tests schreiben und ausführen: Postgres, Nachbauten, temporäre Ordner, übersprungene Tests,
  Umgebungsvariablen, ERiC und Validatoren.
# Für Entwickler: nicht in der Suche der Website (entwicklung-befehle.md, „Navigation und Suche“)
search:
  exclude: true
---

# Tests

Die Tests laufen mit Vitest (`vitest.config.ts`), in der CI nach gemessener Dauer in sieben Teilen (`bun scripts/ci/test-teil.ts <n>/7`, Budget 9 Minuten je Teil, [Laufzeiten](entwicklung-e2e.md#laufzeiten-der-tests)); Dateien ohne Mocks oder Umgebungsänderungen teilen sich dabei einen Worker (`--no-isolate`). Aus `apps/web` heraus gestartet gilt dieselbe Konfiguration (`apps/web/vitest.config.ts`), ohne die Server-Plugins der App.

```sh
bun run test
TEST_DATABASE_URL=postgres://haben:haben@localhost:5432/haben_test bun run test
bun --bun vitest run packages/core     # nur ein Bereich
TEST_DATABASE_URL=postgres://haben:haben@localhost:5432/haben_test bun --bun vitest related --run $(git diff --name-only origin/<branch> HEAD)   # nur Tests, die die geänderten Dateien importieren
```

`related` folgt den Imports: Eine Änderung in `apps/web` wählt meist eine Handvoll Dateien, eine in `packages/core` über dessen `index.ts` drei Viertel der Suite.

**Dauer:** Eine neue Testdatei soll auf dem Runner unter 30 Sekunden bleiben, darüber warnt die CI am Pull Request. Baut jeder Test denselben Vorgang neu auf, prüfe ihn lieber in einem Ablauf auf alles, was daraus folgt.

**Kombinationen:** Läuft ein Test über Kontenrahmen, Versteuerung, Leistungsdatum und weitere Felder, wählt `paarweise` (`apps/web/src/server/test-kombinationen.ts`) daraus so viele Fälle, dass jedes Paar von Werten vorkommt: `it.each(paarweise(FAELLE))`. Alle Kombinationen laufen jede Nacht und vor jedem Release, lokal mit `HABEN_ALLE_KOMBINATIONEN=1`. Einen Fall, auf den es einzeln ankommt, schreibst du als eigenen Test.

**Nur nachts:** Finden andere Tests im Pull Request denselben Fehler schon, schreibst du `nachts(…)` oder `nachts.each(…)` aus derselben Datei statt `it`. Diese Fälle laufen jede Nacht und vor jedem Release. Jede Regel behält mindestens einen Test mit `it`.

## Tests mit Postgres

Die Integrationstests in `apps/web/src/server` brauchen `TEST_DATABASE_URL`, sonst werden sie übersprungen.

- **Datenbank je Worker:** Jeder Worker klont seine Datenbank neben der genannten einmal aus der migrierten Vorlage, leert sie zwischen Testdateien per `DELETE` und stellt Startzeilen der Migrationen sowie alle Sequenzen wieder her; ändert ein Test Schema, Defaults, Constraints, Trigger, Funktionen, Rollen, Schemata oder Datenbank-Parameter, klont der nächste Aufruf selbsttätig neu (`apps/web/src/server/test-db.ts`). Auch `leeren` löscht für bekannte Tabellen der Vorlage meist per `DELETE` statt `TRUNCATE`; mit `company` leert es auch den Kleinunternehmer-Verlauf und das Audit-Log.
- **Aufräumen:** Am Ende löscht ein Lauf seine Datenbanken, auch wenn Tests fehlschlugen. Den Rest eines abgebrochenen Laufs löscht der nächste Lauf auf demselben Server.

    Jede Testdatenbank trägt die Kennung ihres Laufs als Kommentar, und der Lauf hält bis zum Ende eine Advisory-Sperre darauf. Gelöscht wird nur, was eine Kennung trägt, deren Sperre niemand mehr hält: Parallele Läufe, die Datenbank aus `TEST_DATABASE_URL` und alles ohne Kennung bleiben stehen (`apps/web/src/server/test-db-lauf.ts`). Startest du einen zweiten Vitest-Lauf mit demselben Datenbanknamen, während der erste noch läuft, bricht der zweite mit einer Meldung ab. Für Playwright gilt das nicht: Ein zweiter Lauf leert zuerst die Datenbank aus `E2E_DATABASE_URL`, wenn er den Hauptserver startet, auch wenn der erste sie noch benutzt.

    Willst du nach dem Lauf in die Datenbanken sehen, setz `HABEN_TEST_DB_BEHALTEN=1`. Diese Datenbanken bekommen keine Kennung, und du löschst sie selbst. Braucht ein Test eine eigene Datenbank, legt er sie mit `createTestDatabase` an, sonst bliebe sie stehen.
- **Zeitlimit:** Ohne eigene Angabe hat ein Test 5 Sekunden, ein Hook (`beforeAll`, `afterEach` …) 10. Reißt einer das Limit, meldet Vitest ihn rot, bricht ihn aber nicht ab. Der Lauf wartet deshalb, bis in der Datenbank des Workers fünf Sekunden lang nichts mehr passiert, höchstens 30 Sekunden, und macht erst dann weiter (`apps/web/src/server/test-runner.ts`).
- **Zahl der Worker:** Nimm höchstens so viele Worker, wie der Rechner Kerne hat; ohne Angabe nimmt Vitest einen weniger. Laufen mehrere Suiten nebeneinander, teil die Kerne mit `--maxWorkers=<n>` auf. Auf vier Kernen brauchte der langsamste von 309 Datenbank-Tests mit acht Workern 4,6 Sekunden, mit dreien 1,7. Reißt ein Test das Limit nur lokal und nur unter Last, wiederhol ihn einzeln, statt das Limit zu erhöhen.
- **Umgebung:** Vor jeder Testdatei ersetzt `apps/web/src/server/test-setup.ts` `DATABASE_URL` und den Belegordner durch Werte für Tests und setzt die übrigen Pflichtvariablen der App. Die Datenbank aus deiner `.env` oder dem Dev-Container erreicht so kein Test, auch wenn er Module mit Datenbankzugriff statisch importiert.

    Übergibt ein Test einem Skript eine eigene Umgebung (`env`) ohne `...process.env`, gehört `--no-env-file` dazu: Aus `apps/web` gestartet liest Bun die fehlenden Variablen sonst aus `apps/web/.env`.
- **Feste Daten:** Bucht oder erwartet ein Test etwas an einem festen Tag, gibt er auch den übrigen Schritten einen Tag mit: `reverseAllocation(…, "2026-06-05")`, beim Lieferschein `issueDate`, beim Kleinunternehmer `kleinunternehmerGespeichertAm` (`apps/web/src/server/db/test-protokoll.ts`). Sonst gilt heute, und der Test fällt am nächsten 1. Januar um. Ein Tag im laufenden Jahr liegt Anfang Januar oft noch in der Zukunft, und viele Schritte lehnen ihn ab: den 1. Januar nehmen oder den Tag als heutigen übergeben. Beides prüft ein Lauf mit vorgestellter Uhr (`libfaketime`) für Vitest und ein eigenes Postgres.
- **Platzhalter-PDF:** Um bei den fünf Belegarten ohne eigenes Layout (Rechnungen, Angebote, Auftragsbestätigungen, Lieferscheine, Mahnungen und Entwurfsvorschauen) nicht jedes Mal Typst samt Schriften zu starten, setzt `setupTestDb()` ein minimales Platzhalter-PDF (XML und Einbettung laufen weiter echt); Tests, die PDF-Inhalt, Schriften oder Bilder prüfen, rufen `setupTestDb({ echtePdf: true })` auf.
- **Rechte:** Der Benutzer braucht `CREATEDB` und, damit die Tests gesperrte Tabellen leeren können, Superuser-Rechte. Der aus `compose.yml` hat beides.

> [!IMPORTANT]
> `TEST_DATABASE_URL` niemals auf einen Server mit echten Daten zeigen lassen. Die Tests löschen und überschreiben die Datenbanken `<name>_vorlage` und `<name>_<Nummer>` daneben.

## Nachbauten für Tests

- **sevDesk-Umzug:** Neue Tests des sevDesk-Umzugs nehmen `sevdeskFakeFetch` (`apps/web/src/server/modules/archiv/test-sevdesk-api.ts`) und beantworten nur die Pfade, auf die es ihnen ankommt; den Rest beantwortet es wie ein leeres Konto in Buchhaltungsversion 1.0. Ein neuer Abrufschritt, der kein leeres Ergebnis verträgt, etwa `/AccountingType/{id}`, bekommt seine Grundantwort dort und nicht in jedem einzelnen Test.
- **Skripte für die Konsole:** Tests der Skripte aus `apps/web/public`, die in der Konsole eines anderen Programms laufen (`lexware-sicherung.js`, `fastbill-belege.js`, `fastbill-datev.js`), nehmen `fakeBrowser` und `runInConsole` (`apps/web/src/server/modules/archiv/test-browser-skript.ts`): Downloads und Blob-Adressen nachgebaut, Pausen ohne echtes Warten.

## Temp-Ordner

- **Ordner je Lauf:** Vitest setzt für jeden Lauf `TMPDIR` auf einen eigenen Ordner `haben-test-<PID>-…` und löscht ihn am Ende; was Tests mit `tmpdir()` anlegen, verschwindet mit.

    Alle Worker des Laufs teilen sich diesen Ordner: Ein Test, der prüft, dass Code seine Temp-Ordner aufräumt, setzt `TMPDIR` auf einen eigenen Ordner (`vi.stubEnv("TMPDIR", …)`, wie in `packages/elster/src/process-client.test.ts`) und prüft, dass der danach leer ist.
- **Abgebrochene Läufe:** Den Ordner eines abgebrochenen Laufs löscht ein späterer Lauf bei seinem Start, wenn der Prozess des abgebrochenen nicht mehr läuft.
- **Im Arbeitsspeicher:** Die CI legt den Ordner mit `TMPDIR=/dev/shm` in den Arbeitsspeicher: Die Dateiablage ruft für jede neue Belegdatei `fsync` auf, und auf der Platte wartete das unter der Last der parallelen Worker sekundenlang.

    Wackeln Tests mit Belegdateien lokal, hilft unter Linux dasselbe; die ganze Suite belegt dort mit 4 Workern bis rund 4 GB Arbeitsspeicher. Tests, die vor einer Migration anfangen, kopieren den Ordner `drizzle` mit `kopiereMigrationen` (`server/db/test-migrationen-kopie.ts`), also ohne die großen Schnappschüsse.

Ältere Versionen ließen ihre Temp-Ordner direkt in `$TMPDIR` liegen. Einmalig löschen, wenn gerade kein Testlauf läuft, auch keiner in einem anderen Worktree:

```sh
find "${TMPDIR:-${TMP:-${TEMP:-/tmp}}}" -mindepth 1 -maxdepth 1 -type d \( -name 'haben-belege-*' -o -name 'haben-migration*' -o -name 'haben-mandate-*' -o -name 'haben-trigger-*' -o -name 'haben-firmendaten-migration-*' -o -name 'eric-test-*' -o -name 'eric-review-*' \) -exec rm -rf {} +
```

## Übersprungene Tests

Einige Tests brauchen Werkzeuge oder Daten, die nicht überall da sind. Fehlen sie, werden die Tests übersprungen oder schlagen fehl; ein grüner Lauf heißt dann nur, dass der Rest grün ist. Was übersprungen wurde, gehört deshalb in die Beschreibung des Pull Requests:

| Fehlt | Folge | Im Dev-Container | In der CI |
| --- | --- | --- | --- |
| `AUTHELIA_TEST_ISSUER`, `AUTHELIA_TEST_USERS_FILE` | Reale Authelia-Referenztests ohne eigene Testinstanz übersprungen | nein | nein |
| `TEST_DATABASE_URL` | alle Postgres-Tests übersprungen | mit `-e`, siehe [Prüfungen ohne Bun auf dem Rechner](entwicklung-umgebung.md#prüfungen-ohne-bun-auf-dem-rechner) | ja |
| `pdftotext`, `pdffonts`, `pdfimages` (poppler-utils) | Tests zu Text, Schriften und Bildern in erzeugten PDFs werden übersprungen oder schlagen fehl | ja | ja |
| `helm` | Tests des Helm-Charts in `scripts/deploy-vorlagen/helm.test.ts` übersprungen | nein | ja |
| `zip`, `unzip` | Test des Pakets „Haben für Mein ELSTER“ schlägt fehl | ja | ja |
| `cc` | ERiC-Tests mit nachgebauter Bibliothek übersprungen | nein | ja |
| ERiC (`ERIC_HOME` oder `ERIC_DIR`) | Tests mit echtem ERiC übersprungen | nein | nein |
| Netz, solange die Schemas nicht in `.cache/dk-schemas` liegen | Prüfung gegen die Schemas der Deutschen Kreditwirtschaft für SEPA übersprungen | ja | ja, sonst Fehler |
| `HABEN_SUCHMESSUNG=1` | Messung der Schnellsuche mit den Mengen aus #617 übersprungen (`search-messung.test.ts`, [Entscheidung](adr/suche-postgres.md)); läuft zwei bis drei Minuten: `docker compose run --rm -u bun -e TEST_DATABASE_URL=postgres://haben:haben@db:5432/haben_test -e HABEN_SUCHMESSUNG=1 app bun --bun vitest run apps/web/src/server/functions/search-messung.test.ts` | mit `-e` | nachts und vor jedem Release (`ci-voll.yml`) |
| `ERIC_DOKU` (Dokumentation von ERiC mit den Schemas für Lohnsteuerbescheinigung und Gewerbesteuer) | Schema-Tests in `packages/elster/src/lstb.test.ts` und `packages/elster/src/kst.test.ts` übersprungen | nein | nein |
| Java, wenn `ERIC_DOKU` gesetzt ist | beide Schema-Tests schlagen fehl. Sonst brauchen nur `kosit` und `zugferd` Java (eigene Befehle, keine Tests) | nein | `kosit` und `zugferd` als eigene Jobs |

## Umgebungsvariablen für Tests und Image

Für Betreiber nicht gedacht, deshalb nicht in [Konfiguration](installation-konfiguration.md):

| Variable | Wofür |
| --- | --- |
| `ENABLE_BANKING_API_URL`, `VIVID_API_URL`, `STRIPE_API_URL`, `PAYPAL_API_URL` (Live und Sandbox), `AMAZON_SP_API_URL`, `AMAZON_LWA_TOKEN_URL`, `ETSY_API_URL`, `ETSY_TOKEN_URL`, `ETSY_AUTH_URL`, `EBAY_API_URL`, `EBAY_TOKEN_URL`, `EBAY_AUTH_URL`, `GOOGLE_PLAY_TOKEN_URL`, `GOOGLE_PLAY_STORAGE_URL`, `APP_STORE_CONNECT_URL`, `EVATR_API_URL`, `FASTBILL_API_URL`, `MOCO_API_URL`, `ERIC_DOWNLOAD_URL` | andere Adresse des Anbieters, etwa ein Nachbau auf `localhost` in Tests; ohne Angabe die echte |
| `PDF_WORKER_PATH` | Prozess für die Vorschau von PDF-Belegen; im Image gesetzt, nötig für jeden gebauten Server (`bun run --cwd apps/web start`), nicht für den Entwicklungsserver |
| `ERIC_WORKER_PATH`, `HABEN_EINVOICE_DIR` | Pfad zum ERiC-Worker bzw. zu `packages/dokumente` (Typst-Vorlage, Schriften); im Image gesetzt |
| `ELSTER_SIMULIERT_DAUER_MS` | ohne ERiC: so viele Millisekunden braucht jede Antwort des simulierten Clients, für Tests mit langsamem ERiC |
| `PORT` | Port des App-Servers, im Image `3000` |
| `HABEN_TEST_DB_BEHALTEN` | `1`: Die Datenbanken eines Laufs von Vitest oder Playwright bleiben danach stehen ([Tests mit Postgres](#tests-mit-postgres)) |
| `HABEN_COMMIT` | Commit des Images aus dem gleichnamigen Build-Argument, `haben status` zeigt ihn |

## Tests mit echtem ERiC

ERiC darf nicht im Repository oder in der CI liegen. Ist es lokal da (`ERIC_HOME` oder per `install-cli.ts` nach `ERIC_DIR` geladen), prüft ERiC zusätzlich lokal Schema und Plausibilität; gesendet wird nichts:

- `packages/elster/src/eric-*.test.ts` bauen jede Nachricht in vielen Varianten; ohne ERiC werden sie übersprungen. Fälle für ein Jahr, dessen Plugin dem geladenen ERiC fehlt, ebenso.
- Die Integrationstests in `apps/web/src/server` lassen über `EricGeprueftClient` (`test-eric.ts`) jedes XML aus ihren Szenarien von ERiC prüfen.

```sh
bun packages/elster/src/install-cli.ts --lizenz-akzeptiert   # einmalig, lädt nach ERIC_DIR (Standard data/eric)
ERIC_DIR=data/eric bun --bun vitest run packages/elster
ERIC_DIR=data/eric TEST_DATABASE_URL=postgres://haben:haben@localhost:5432/haben_test bun run test
bun packages/elster/src/check-formats-cli.ts   # Nachrichten des Postfachs; auch als Knopf unter Einstellungen › ELSTER › ERiC
```

Ohne Linux x86_64 (arm64) laufen die Tests mit `ERIC_WORKER_COMMAND` wie unter [ELSTER auf arm64](installation-eric.md#elster-auf-arm64); emuliert dauert ein Aufruf rund 25 Sekunden, alle Dateien zusammen rund 40 Minuten. Die Test-Hersteller-ID `74931` sperrt ERiC seit 39.4 auch für die lokale Prüfung (Entwicklerhandbuch, Kap. 10.1.1); die Tests nehmen `ELSTER_HERSTELLER_ID` oder eine Platzhalter-ID.

## Schemas der SEPA-Überweisung und -Lastschrift

`sepa.test.ts` (pain.001.001.09) und `sepa-lastschrift.test.ts` (pain.008.001.08) in `packages/core/src` prüfen die Dateien gegen das Schema von ISO 20022 und gegen das Technical Validation Subset der Deutschen Kreditwirtschaft (Anlage 3 des DFÜ-Abkommens).

Die ISO-Schemas dürfen frei weitergegeben werden und liegen in `packages/core/test-fixtures/sepa/`. Die der DK stehen auf ebics.de ohne Lizenzangabe und deshalb nicht im Repository: Die Tests laden sie von einem festen Commit, prüfen den SHA-256 und behalten sie in `.cache/dk-schemas`, die CI im Cache von GitHub Actions. Was ohne sie passiert, steht unter [Übersprungene Tests](#übersprungene-tests). Bringt eine neue Version der Anlage 3 neue Schemas, kommen Adressen und Prüfsummen in `sepa-test-schema.ts`.

## KoSIT-Validator

Der CI-Job `kosit` erzeugt die Beispielrechnungen aus `packages/dokumente/src/beispielrechnungen.ts` in allen Formaten und prüft sie mit dem KoSIT-Validator und der XRechnung-Konfiguration. Lokal mit Java 25 und Validator und Konfiguration von GitHub (`itplr-kosit/validator`, `itplr-kosit/validator-configuration-xrechnung`, Versionen in `.github/workflows/ci.yml` unter `KOSIT_VALIDATOR` und `KOSIT_XRECHNUNG`):

```sh
KOSIT_JAR=/pfad/validator-<version>-standalone.jar \
KOSIT_CONFIG=/pfad/scenarios.xml \
bun run --cwd packages/dokumente kosit /tmp/haben-kosit
```

Ohne die Variablen sucht das Skript unter `/var/tmp/kosit/` (das `*-standalone.jar` in `validator/`, `xr/scenarios.xml`). Neue Versionen von Validator, Konfiguration und Mustang bringt Renovate als Pull Request; dessen Jobs `kosit` und `zugferd` prüfen die Rechnungen damit.

## ZUGFeRD-PDFs

Der CI-Job `zugferd` erzeugt die ZUGFeRD-PDFs der Beispielrechnungen, dazu eine Rechnung in jeder Variante der eingebauten Layouts, und prüft sie mit dem [Mustang-Validator](https://github.com/ZUGFeRD/mustangproject): das PDF als PDF/A-3 (veraPDF) und das eingebettete `factur-x.xml` nach Factur-X. Lokal mit Java und `Mustang-CLI-<version>.jar` aus den Releases von `ZUGFeRD/mustangproject` (Version in `.github/workflows/ci.yml` unter `MUSTANG`):

```sh
MUSTANG_JAR=/pfad/Mustang-CLI-<version>.jar bun run --cwd packages/dokumente zugferd /tmp/haben-zugferd
```
