---
title: "Entwicklung: an Haben mitarbeiten"
description: >-
  Voraussetzungen und Konventionen für alle, die an Haben mitarbeiten, und wo Umgebung, Befehle, Tests,
  Migrationen und Releases stehen.
# Für Entwickler: nicht in der Suche der Website (entwicklung-befehle.md, „Navigation und Suche“)
search:
  exclude: true
---

# Entwicklung

Den Aufbau im Detail beschreibt [Architektur](architektur.md).

## Voraussetzungen

- [Bun](https://bun.com) in der Version aus `packageManager` in `package.json` (Laufzeit und Paketmanager zugleich; Node, npm und pnpm braucht Haben nicht)
- PostgreSQL 19, lokal oder als Container
- Alternativ zu beiden: Docker oder Podman mit Compose, siehe [Mit Docker Compose](entwicklung-umgebung.md#mit-docker-compose)
- Optional: ein C-Compiler (`cc`) für die ERiC-Tests mit nachgebauter Bibliothek, Java 25 (wie in der CI) für den KoSIT-Validator
- Optional: poppler-utils (`pdftotext`, `pdffonts`, `pdfimages`) für die Tests erzeugter PDFs, siehe [Übersprungene Tests](entwicklung-tests.md#übersprungene-tests)

## Wobei brauchst du Hilfe?

<div class="grid cards" markdown>

- :material-rocket-launch-outline: **[Lokale Umgebung](entwicklung-umgebung.md)**

    Bun, Docker, Testdaten, Lasttest.

- :material-code-tags: **[Befehle](entwicklung-befehle.md)**

    Typecheck, Lint, Doku, Regeln.

- :material-flask-outline: **[Tests](entwicklung-tests.md)**

    Vitest, Postgres, ERiC, Validatoren.

- :material-bug-outline: **[Ende-zu-Ende-Tests](entwicklung-e2e.md)**

    Playwright, Laufzeiten, Bilder.

- :material-server-outline: **[Migrationen](entwicklung-migrationen.md)**

    Anlegen, versiegelte Tabellen.

- :material-map-outline: **[Erweitern](entwicklung-erweitern.md)**

    Struktur, Bankformat, Kategorie.

- :material-chart-box-outline: **[Jahreswerte](entwicklung-jahreswerte.md)**

    Werte je Jahr und ihre Prüfung.

- :material-truck-outline: **[Veröffentlichen](entwicklung-veroeffentlichen.md)**

    Release, Stores, Fixes.

- :material-shield-check-outline: **[SSO](entwicklung-sso.md)**

    Testanbieter, Browser, Authelia.

</div>

## Konventionen

### Geld, Sätze und Mengen

- **Geld in ganzen Cent** (`Cents`), nie als Gleitkommazahl. Parser rechnen Dezimaltext direkt in Cent um. Eingegebene Beträge liest `parseEuro`, in Formularen, Schnellsuche und CSV-Import; einen ungültigen meldet `amountError`. Kontoauszüge und Exporte anderer Programme lesen die Parser in `packages/import` nach deren Format.
- **Steuersätze in Basispunkten** (`BasisPoints`): 1900 = 19 %, 700 = 7 %.
- **Mengen in Tausendsteln** (`Millis`): 152 Stunden = 152000, 0,5 Tage = 500.
- **Privatanteil mit bis zu zwei Nachkommastellen, Hebesatz und Kirchensteuersatz der Ausschüttung in ganzen Prozent** (`Prozent`): 20 = 20 %, 81.63 = 81,63 %. Bei Basispunkten ist 100 = 1 %. Den Privatanteil am Beleg liest `privatSatz` (0,01 bis 99,99 %, Komma oder Punkt), angezeigt wird er mit `prozentText`.
- **Einheit im Typ:** `Cents`, `BasisPoints`, `Millis` und `Prozent` tragen ihre Einheit (`packages/core/src/einheit.ts`, #1132), verschiedene Einheiten passen nicht zueinander. Eine schlichte Zahl passt weiter, auch ohne `as`. `as Cents` deutet dagegen auch eine andere Einheit um; `bun run lint` meldet es für alle vier.
    - Spalten für Beträge, Sätze und Mengen tragen sie in `apps/web/src/server/db/schema.ts` mit `.$type<Cents>()`, `.$type<BasisPoints>()`, `.$type<Millis>()` oder `.$type<Prozent>()`, Felder in JSON-Spalten mit denselben Typen; eine Migration entsteht dadurch nicht. Cent-Spalten sind `bigint` mit `mode: "number"`, also bis 2⁵³ Cent statt 21,4 Mio. € je Wert (#2587); `bun run lint` meldet eine Cent-Spalte, die nicht mit `bigint` und `mode: "number"` beginnt.
    - Zod-Schemas bekommen sie über `inCents`, `inBasisPoints`, `inMillis` und `inProzent` (`packages/core/src/einheit-schema.ts`): `inCents(z.number().int().min(0)).nullable()`; Prüfung, Meldungen und JSON-Schema bleiben gleich.
    - SQL über Cent liefert `bigint`, und der Treiber gibt das als Text zurück: `sum(…)::bigint` mit `.mapWith(Number)` im `select` oder `Number(…)` am Ergebnis von `execute`. Kein `::int` auf Cent, das endet bei 21,4 Mio. € (#2587).

        In den Tests liest `testClient` (`apps/web/src/server/test-db-client.ts`) `bigint` dagegen als Zahl, damit Zusicherungen Beträge vergleichen; die Verbindung der App liefert bei rohem SQL weiter Text, deshalb wandelt der Code dort selbst.
    - Basispunkte gehen nicht über `parseEuro` und `formatDecimal`, die nur Cent kennen: Prozentfelder lesen über `parsePercent` (mit `negative` auch negativ) oder für ganze Prozent über `parseWholePercent`; angezeigt wird mit `formatPercent` oder, ohne `%`, mit `formatHundredths`. In den Importen gilt das auch für `parseGermanAmount`; für einen Satz in derselben Schreibweise („19,00“) gibt es `parseGermanRate`.

### GoBD, Audit und Geheimnisse

- **Unveränderlichkeit (GoBD) in der Datenbank:** Festgeschriebene Rechnungen, Buchungen, gesendete Voranmeldungen, Bankumsätze und aus Lexware Office übernommene Daten sperren Postgres-Trigger gegen `UPDATE` und `DELETE`, ebenso gegen `TRUNCATE`. Korrekturen sind neue Datensätze (Storno, Gegenbuchung, berichtigte Anmeldung). Beim Festschreiben einer Buchung prüft ein Trigger Soll = Haben. Eine Sperre oder ein Siegel wird nie gelockert, damit etwas funktioniert.
    - Eine neue Tabelle mit Trigger gegen `DELETE` oder mit Audit-Trigger braucht auch einen vor `TRUNCATE` (`haben_reject_truncate`, sonst schlägt `apps/web/src/server/db/truncate.test.ts` fehl).
    - Eine Migration an einer versiegelten Tabelle (`invoices`, `journal_entries`, …) oder ihren Kindtabellen folgt [Versiegelte Tabellen ändern](entwicklung-migrationen.md#versiegelte-tabellen-ändern). Daten festgeschriebener Zeilen ändert sie nicht, sie füllt auch keine neue Spalte für sie.
    - An Zeilen eines älteren Formats erwartet die Prüfung in Spalten, die erst ein späteres Format liest, `NULL` oder den Standardwert beim Anlegen dieses Formats, in solchen Kindtabellen keine Zeile (`siegel-dokumente.test.ts`). `haben_seal_format` hält beides fest und bricht ab, wenn das Dokument eine neue Spalte nicht unter ihrem Namen führt.
    - An Zeilen aus der Zeit vor den Dokumenten (Format 0) erwartet sie in Spalten, die das Siegel nicht abdeckt, `NULL` oder den Standardwert bei der Umstellung (`apps/web/src/server/db/siegel-altbestand.test.ts`).
    - Ausnahmen: Am Angebot stehen die Spalten, die nach dem Festschreiben änderbar bleiben, nicht im Dokument; an der Anlage nur die, die `haben_reject_booked_asset` ab der ersten Buchung sperrt, und eine Spalte der Anlage, die je gebuchtem Jahr fest wird (wie die Sonder-AfA), kommt in den Teil `assets` des AfA-Dokuments. `siegel-dokumente.test.ts` nennt diese Spalten.
    - Eine neue nur anhängbare Tabelle ohne Siegel bekommt einen Audit-Trigger beim Einfügen, und dieselbe Migration trägt sie in `haben_audited_append_only_tables()` ein (sonst schlägt `apps/web/src/server/modules/auswertungen/integrity-anhaengbar.test.ts` fehl).
- **Audit-Log:** Änderungen laufen über `withActor` (`apps/web/src/server/db/actor.ts`), damit der Trigger sie dem Nutzer zuschreibt. Neue Tabellen bekommen einen Audit-Trigger.
- **GoBD-Bausteine gibt es einmal:** Neue Tabellen nutzen die vorhandenen Trigger-Funktionen (`haben_audit`, `haben_append_only`, `haben_reject_truncate`, `haben_seal`), Dateien und Prüfwert die aus `@speicherstadt/gobd-kern` (`apps/web/src/server/storage.ts`, `apps/web/src/lib/pruefwert.ts`).

  Es gibt keine eigene Hash-Kette, Siegel- oder Sperrlogik und kein direktes Schreiben in `audit_log` (Ausnahme: der Hinweis einer Migration, die das Format von Daten umsetzt, wie in `0480_siegel_dokumente.sql`); ein Ereignis ohne eigene Tabelle bekommt eine Ereignistabelle mit Audit-Trigger wie `token_events` (`0186_oidc_gruppen_trigger.sql`). Was ohne Bezug auf Haben auch andere Apps brauchen, gehört in [`gobd-kern` in bausteine](#pakete-aus-bausteine).
- **Geheimnisse** (Schlüssel, Passwörter, Tokens) liegen mit AES-256-GCM verschlüsselt in einer Spalte namens `ciphertext`, die `haben_audit` auslässt. Ausnahme: Das native 2FA-Plugin von Better Auth verschlüsselt Authenticator-Schlüssel und Wiederherstellungscodes mit XChaCha20-Poly1305 aus `BETTER_AUTH_SECRET` ([Implementierung](https://github.com/better-auth/better-auth/blob/v1.7.20/packages/better-auth/src/crypto/index.ts)). Für die Kompatibilität zum Plugin bleibt dessen Format erhalten; `two_factor.ciphertext` und `two_factor.backup_codes_ciphertext` sind beide vom Audit ausgeschlossen.

### Server, Module und Abfragen

- **Server-Funktionen bleiben dünn:** In `apps/web/src/server/functions/` hängt jede Funktion mit Daten `authMiddleware` an, validiert die Eingabe mit Zod und ruft die Logik im passenden Modul unter `apps/web/src/server/modules/` auf.
- **Modulgrenzen:** Aus einem anderen Modul nur über dessen `index.ts` importieren; die Prüfung in `scripts/modulgrenzen/` bricht `bun run lint` und damit die CI sonst ab ([Automatische Prüfungen der Regeln](mitwirken.md#automatische-prüfungen-der-regeln)).

    Fehlt dort ein Name, ergänze ihn in der `index.ts`. Ein Modul importiert nur Module, die in `scripts/modulgrenzen/schichten.ts` vor ihm stehen. Neuer Code gehört in das Modul, dessen Tabellen er schreibt ([Module im Server](architektur-module.md#module-im-server)).
- **ERiC nie im App-Prozess:** Jeder Aufruf geht über einen kurzlebigen Kindprozess (`packages/elster/src/worker.ts`).
- **Typst nie im App-Prozess:** PDFs aus eingebauten Vorlagen setzt `setzeVorlage` (`packages/dokumente/src/satz.ts`) im Render-Prozess, den Bewirtungsbeleg ein eigener (`modules/belege/bewirtungsbeleg.ts`). Bricht Typst ab, endet sonst die App.
- **Kein `void` vor einer Abfrage:** Drizzle schickt eine Abfrage erst bei `await`, `.then(…)` oder `.catch(…)` ab, `void db.update(…)` speichert also nie etwas. Kann der Aufrufer nicht warten, hängt `.catch(…)` mit einem Eintrag im Log daran. `bun run lint` meldet `void` vor einer solchen Abfrage über `db` oder `tx`.
- **Teure Lesezugriffe ohne JIT:** Abfragen mit korrelierten Unterabfragen über alle Archivbelege (`effectivePayment` und Verwandte aus `modules/auswertungen/`) schätzt PostgreSQL mit Kosten, die mit dem Quadrat der Belege wachsen.

    Über `jit_above_cost` kompiliert es dann Hunderte Funktionen: Bei 1000 Belegen dauerte der Abgleich je Jahr so gut 3 s statt 14 ms. Solche Abfragen laufen über `ohneJit` (`apps/web/src/server/db/ohne-jit.ts`), das `jit` nur für die eigene Transaktion abschaltet; `apps/web/src/server/modules/archiv/archiv-jit.test.ts` prüft die Pläne mit `auto_explain`.

    Der DATEV-Jahresabgleich gleicht Belegnummern über eindeutige Schlüssel ab. So kann er alle Nummernvarianten aus sevDesk prüfen, ohne je Buchung erneut den Belegbestand zu lesen.

### Code und Werkzeuge

- **Funktional statt objektorientiert:** reine Funktionen, die Daten nehmen und Daten zurückgeben, Seiteneffekte am Rand; Abhängigkeiten werden übergeben. Funktionskomponenten und Hooks, keine Klassen (außer den Unterklassen von `UserError`), Fehler als Werte, wo der Code das schon so macht. Klare Namen, keine Doppelungen und kein toter Code, Kommentare sagen warum.
    - Kein `let` im Produktionscode (Tests ausgenommen): zuerst eine Funktion extrahieren, die den Wert zurückgibt, sonst `const` mit Ausdrücken, `map`/`filter`/`reduce` oder `Array.from`.

        Maßstab ist, dass der Ersatz besser liest als die Schleife: Eine kleine Funktion, deren Schleife einen Cursor bewegt und ihn zurückgibt (nächster Werktag, eine Kette hoch, die Stelle eines Parsers), behält ihr `let` mit `// let: <Grund>` direkt darüber. `bun run lint` meldet jedes neue `let` ohne diese Markierung.
    - Kein Ersatz für `let` sind Mutation über Umwege, etwa ein leeres `{} as …`, das später `Object.assign` oder Zuweisungen füllen; eine Rekursion, deren Tiefe ein Kommentar begründen muss; `[x, ...rekursion()]`; `Array.from({ length: n })` als Schleife ohne Abbruch; ein `reduce`, das seinen Akkumulator verändert; ein zweiter Durchlauf, der die Bedingung des ersten umgekehrt wiederholt.
- **Eine Datei tut eine Sache:** ab etwa 400 Zeilen teilen (auch CSS und Typst-Vorlagen), eine Funktion über 80 Zeilen ohne Leerzeilen (Tests ausgenommen).

    Ältere größere Dateien stehen in `.checks/large-files.txt`; Neues kommt möglichst in eine eigene Datei; wer eine davon berührt, teilt sie gleich mit, wo es ohne großen Umbau geht (Pfadfinder-Regel in [Mitwirken](mitwirken.md), [Automatische Prüfungen der Regeln](mitwirken.md#automatische-prüfungen-der-regeln)). Ein Refactor ändert kein Verhalten.
- **Formatierung mit Biome:** `bun run format` formatiert JavaScript, TypeScript und JSON (160 Zeichen breit, doppelte Anführungszeichen); `bun run lint` und die CI prüfen das. CSS und Markdown formatiert Biome nicht. Reine Formatier-Commits stehen in `.git-blame-ignore-revs`; damit `git blame` sie lokal überspringt, einmal `git config blame.ignoreRevsFile .git-blame-ignore-revs` und `git config blame.markIgnoredLines true`.
- **Lint mit Biome:** Abgeschaltete Regeln stehen mit Grund in `biome.jsonc`. Eine Ausnahme an einer Stelle steht direkt davor als `// biome-ignore lint/<gruppe>/<regel>: <Grund>`.
- **Imports mit `.ts`-Endung** (`allowImportingTsExtensions`). Der ERiC-Worker und das Migrationsskript laufen unter Bun direkt aus den Quellen, ohne Build.
- **Bun statt Node:** Die Skripte starten Vite, Vitest, Playwright, Biome, tsc und drizzle-kit mit `bun --bun`; ohne den Schalter nähme Bun das `node` aus deren Startzeile, falls eines installiert ist.

    Install-Skripte führt `bun install` nur für die Pakete in `trustedDependencies` aus (esbuild lädt sein Binary, koffi sein natives Modul für ERiC). `bunfig.toml` legt die Abhängigkeiten wie früher pnpm isoliert ab: Jedes Paket sieht nur, was es selbst einträgt.
- **Technik nach `tech-stack.md`** in [firsttris/workflows](https://github.com/firsttris/workflows). Abweichungen hier: schlichtes CSS mit Variablen in `apps/web/src/styles.css` statt Tailwind, eine eigene `Icon`-Komponente statt lucide, Typst für das PDF der Rechnung.

### Sprache und Namen

- **Oberfläche auf Deutsch**, auch Fehlermeldungen, die beim Nutzer ankommen.
- **Namen:** Ein neuer Name folgt seinen Nachbarn, in Code, Schema und Schnittstellen.
    - Nachbarn sind die Spalten derselben Tabelle, die Felder derselben Ressource in REST-API, MCP und Feldvertrag, die Namen derselben Datei. Bei Enum-Werten sind es die Werte desselben Felds.

        An `documents` heißt ein neuer Betrag also englisch (`stated_gross` neben `gross`), eine neue Adressangabe an Kontakten deutsch (neben `strasse`, `plz`, `ort`). Ein neues MCP-Werkzeug heißt wie die vorhandenen (`ueberfaellige_rechnungen`), ein neuer Belegstatus deutsch wie `"gebucht"`, ein neuer Rechnungsstatus englisch wie `"final"`.
    - Sind die Nachbarn gemischt, zählen die fachlich nächsten: ein neuer Schalter an Kontakten wie `is_customer`, eine neue Anschrift wie `strasse`.
    - Ohne Nachbarn, etwa bei einer neuen Tabelle oder Ressource, ist der Name englisch. Deutsche Fachbegriffe bleiben erlaubt, wo der englische ungenau wäre (`belegAnteile`, `kirchensteuer`).
    - Innerhalb einer Datei hat ein eigener neuer Begriff eine Sprache: nicht `BelegKopf` neben `DocumentHeader`. Namen aus Schema und Schnittstelle bleiben, wie sie sind.
    - Die Sprache kommt von den Nachbarn, die Schreibweise ist die übliche, auch wenn ein Nachbar davon abweicht:
        - Tabellen, Spalten, Enum-Werte und MCP-Werkzeuge in `snake_case` (`wieder_offen`).
        - Variablen, Funktionen und die Felder von REST-API, MCP und Feldvertrag in `camelCase` (`isCustomer`, `unitPrice`), Komponenten und Typen in `PascalCase`, feste Werte auf oberster Ebene in `UPPER_SNAKE_CASE` (`PAYMENT_PROVIDERS`).
        - Dateien und CSS-Klassen in `kebab-case`; eine Datei in `components/` heißt wie ihre Komponente.
        - Ein Wahrheitswert liest sich als Aussage (`active`, `geprueft`, `isCustomer`).
        - Umlaute werden umschrieben (`uebernommen`).
        - Was ein Werkzeug oder Standard vorschreibt, bleibt, in jeder Schreibweise: Routen nach TanStack Router, `SKILL.md`, Felder nach OAuth wie `redirect_uris`.
        - Fachbegriffe nur abgekürzt, wo die Quelle es tut (`kz`, `ust`), technische Abkürzungen wie bei den Nachbarn (`tx`, `ctx`, `btn`). Codes aus einer Quelle behalten deren Schreibweise (`SKR03`, `CORE`, `BW`).
    - Bestehende Namen werden nicht nur wegen der Sprache oder Schreibweise umbenannt.
- **Dateinamen:** `<Art>-<Nummer oder Zeitraum>[-<Zusatz>][-<Betrieb>].<Endung>`, deutsch oder in der Sprache des Belegs, Wörter mit `-` verbunden: `Rechnung-RE-2026-1-Muster-GmbH.pdf`, `BWA-2026-03-Muster-GmbH.pdf` (#2535). In der [ZIP einer Liste](rechnungen-liste.md#liste-als-zip) steht das Datum vorn und der Kunde oder Lieferant statt des Betriebs.
    - Den Betrieb nennt, was das Haus verlässt: der Name aus den Firmendaten wie auf dem Beleg, mit Rechtsform und Umlauten, bei einem festgeschriebenen Beleg, der übermittelten Lohnsteuerbescheinigung und dem Gesellschafterbeschluss der dort gespeicherte; Mahnung und Entgeltabrechnung speichern ihn nicht und nehmen den heutigen.

        Den Dateinamen baut immer `companyFilename` (`packages/dokumente/src/dateiname.ts`), den Zeitraum von BWA, Kassenbuch, Saldenliste und Kontenblatt `zeitraumImDateinamen` (`packages/core/src/bwa-export.ts`); `fileSafe` ersetzt Leerraum und Zeichen, die in Dateinamen nicht gehen, und lässt Steuer- und Richtungszeichen weg (`ohneSteuerzeichen` in `packages/core/src/dateiname.ts`, auch für Namen von außen). `companyFilename` fasst dazu freistehende Trenner im Betrieb zusammen und kürzt ihn über 200 Byte.
    - Steht ein Mitarbeiter, ein Gesellschafter oder ein einzelner Betrieb im Namen, bereinigt ihn `namePart` (dieselbe Datei): nur Buchstaben und Ziffern, dazwischen `-`. Nur das Protokoll einer Anlage EÜR je Betrieb schreibt die Umlaute dabei um (`jahreserklaerung/abgaben.ts`). Die übermittelte Lohnsteuerbescheinigung nimmt auch hier den dort gespeicherten Namen.
    - Ohne Betrieb bleiben Lieferschein und Stundennachweis als Anhang einer Rechnung (ihr Name ist mit ihr versiegelt), früher erstellte Beschlussvorlagen (ihr Name ist unveränderlich gespeichert), Entwürfe, SEPA-Dateien, die Bestätigung einer USt-IdNr. sowie interne Dateien wie Jahresarchiv, Verfahrensdokumentation und Protokolle.
    - Gibt ein Format den Namen vor, gilt dieser: `EXTF_…` (DATEV), `UStVA_…` (Mein ELSTER).

### Oberfläche und Belegvorlagen

- **Props:** Komponenten kommen mit etwa zwölf Props aus. Werte für viele Seiten lesen sie aus dem Routen-Kontext. Zusammengehörige Angaben wie Titel, Text und Knopf einer Rückfrage bilden ein Objekt. Ein Sammelobjekt für einen ganzen Bereich macht die Abhängigkeiten unsichtbar. Für Formularbausteine mit HTML-Attributen gilt die Zahl nicht.
- **Code beim Start:** `loader`, `beforeLoad`, `validateSearch`, `loaderDeps` und `head` jeder Seite lädt der Browser schon beim ersten Aufruf, auch an der Anmeldung. Sie importieren deshalb nichts aus `.tsx`-Dateien; gemeinsame Konstanten und Loader stehen in einer `.ts`-Datei ohne Komponenten.

    Ein `type` auf oberster Ebene einer Routendatei mit `typeof` auf eine Funktion hält diese samt ihren Importen fest, auch wenn sie in derselben Datei steht: Funktion und Typ gehören dann in eine eigene Datei. Die CI misst das Ergebnis (`scripts/startcode/`).
- **Oberfläche:** Gestaltung, Knopfarten, Seitenkopf, Rückfragen, Vorschau der Belegeditoren und Barrierefreiheit stehen in [`DESIGN.md`](https://github.com/Speicherstadt/haben/blob/main/DESIGN.md).
- **Daten der Belegvorlagen:** Jedes Feld, das eine Vorlage bekommt, steht mit Beschreibung im Feldvertrag (`packages/dokumente/src/layout-schema.ts`). Danach schreibt `bun scripts/feldvertrag/schreiben.ts` den Skill `belegvorlage` und die Feldtabellen in [Felder](belegvorlagen-felder.md#felder) neu.

    Felder kommen nur dazu: Wegfallen, umbenennen oder den Typ wechseln darf keines einer veröffentlichten Version, sonst brechen eigene Layouts. Steigt `LAYOUT_SCHEMA_VERSION`, friert `bun scripts/feldvertrag/einfrieren.ts` den neuen Stand einmal als `layout-schema.v<n>.json` ein; eine vorhandene Datei überschreibt es nie.

### Quellen und Umzüge

- **Quellen statt Gedächtnis:** Details richten sich nach der Quelle, und wo sie ein Detail entscheidet, steht sie im Kommentar und in der Commit-Nachricht.
    - **E-Rechnung:** EN 16931 und XRechnung (Business Terms wie BT-22), geprüft vom KoSIT-Validator mit `itplr-kosit/validator-configuration-xrechnung` (Versionen in `.github/workflows/ci.yml`).
    - **ELSTER:** die [Entwicklerdokumentation von ERiC](https://www.elster.de/elsterweb/entwickler/infoseite/eric).
    - **DATEV:** die Formatbeschreibung für EXTF/Buchungsstapel; Exporte von Lexware Office weichen davon ab ([Umzug](lexoffice.md)).
    - **Kontenrahmen:** SKR03 und SKR04 von DATEV in dem Stand, den `HABEN_KONTENRAHMEN_STAND` in `scripts/jahreswerte/datev.ts` nennt (Kontonummer, Bezeichnung, Funktion); DATEV entscheidet nur über Format und Kontenrahmen. Widerspricht eine Kontenfunktion dem Gesetz, einer ELSTER-Kennzahl oder der Taxonomie der E-Bilanz, gilt die Norm.
    - **APIs:** [Enable Banking](https://enablebanking.com/docs/api/reference/), [Lexware Office](https://developers.lexware.io/docs/), [Selling Partner API von Amazon](https://developer-docs.amazon.com/sp-api/) (Reports API, Settlement Reports).
    - **FinTS:** die [Spezifikation FinTS 3.0](https://www.fints.org/de/spezifikation) der Deutschen Kreditwirtschaft (Formals, PIN/TAN, Messages).
- **Umzüge: Unsicheres gibt eine Person frei.** Was aus der Quelle nicht eindeutig folgt, bleibt sichtbar offen („unklar“, „zu prüfen“), bis eine Person entscheidet; die Entscheidung wird mit Name und Zeit protokolliert, etwa die Kontoart einer Gutschrift von Hand ([#888](https://github.com/Speicherstadt/haben/issues/888)) oder „ohne Datei“ bestätigt ([#345](https://github.com/Speicherstadt/haben/issues/345)).

    Haben trägt keine Bestätigung ein, die niemand gegeben hat, und ändert sich die Quelle danach, gilt sie nicht automatisch weiter. Was eindeutig und belegt aus der Quelle folgt, übernimmt Haben ohne Rückfrage.
- **Browser-Skripte für den Umzug** (`apps/web/public/lexware-sicherung.js`, `fastbill-belege.js`, `fastbill-datev.js`): Sie holen nur die eigenen Daten der Person, wo die dokumentierte Schnittstelle sie nicht hergibt, und sind nach unserer Einschätzung zulässig ([Darf ich das?](umzug-skripte.md#darf-ich-das)). Gibt es eine dokumentierte Schnittstelle, ist sie der erste Weg. Ein solches Skript:

    - läuft nur im angemeldeten Browser der Person und ruft nur die Adressen auf, die die Web-Oberfläche selbst aufruft;
    - ändert beim Anbieter nichts: ein Formular schickt es nur ab, wenn es wie ein Export nur eine Datei liefert (eine Suche per POST, die nur liest, zählt nicht dazu);
    - macht Pausen und schickt nichts an Haben oder Dritte; das Ergebnis ist ein Download;
    - enthält keinen Code des Anbieters und umgeht keinen Schutz: keine Captchas, keine Umgehung von Rate-Limits, keine Sitzungs- oder CSRF-Token auf den Server, auch nicht in einer Datei des Downloads;
    - nennt Marken der Anbieter nur als Namen, ohne Logos.

    Jeder Kasten, der ein solches Skript in die Konsole einfügen lässt, trägt die Warnung vor fremdem Code (`KonsolenWarnung` in `apps/web/src/components/archiv/`) und steht in deren Test `KonsolenWarnung.test.ts`.

### Konten und Kontenrahmen

- **Geänderte Konten:** DATEV gibt SKR03 und SKR04 je Jahr heraus. Ändert sich ein Konto, das Haben bebucht, wird die Nummer nicht überschrieben: Die Änderung kommt als Zeile in `KONTENAENDERUNGEN` (`packages/core/src/kontenaenderungen.ts`), mit dem letzten Buchungsjahr des früheren Kontos, wenn DATEV das neue erst ab einem Jahr führt, und mit der Fundstelle bei DATEV.

    Kein Modul führt eine eigene Liste früherer Konten. Was daraus folgt, steht unter [Hauptbuch und Transaktionen](architektur-ablauf.md#hauptbuch-und-transaktionen), der Hintergrund in der [Entscheidung: Kontenrahmen je Jahr und frühere Konten](adr/kontenrahmen-ausgaben.md).
- **Neue Systemkonten:** Bei neuen Kategorien oder Kontenfunktionen prüfen, dass `reservedAccountNumbers` (`packages/core/src/own-accounts.ts`) die Nummern erfasst. Eine beim Anlegen freie Nummer kann bereits in `own_accounts` stehen, auch archiviert oder in einem früheren Kontenrahmen. „Kette prüfen“ meldet solche [Kontenkollisionen](buchhaltung-siegel.md). Bestehende Kontenzuordnungen und Buchungszeilen nicht automatisch umdeuten oder umschreiben; dafür braucht es einen gesondert abgestimmten Umgang mit dem Bestand.

### Pakete und Abhängigkeiten

- **Jedes Paket ist die einzige Stelle für sein Thema:** Fachlogik ohne Datenbank steht in `packages/core`, ELSTER-XML und ERiC in `packages/elster`, druckfertige Dokumente in `packages/dokumente`, Parser für Kontoauszüge und Exporte anderer Programme in `packages/import` (was genau wohin gehört: [Pakete](architektur.md#pakete)). Das Format der E-Rechnung, die Unveränderbarkeit und die Bausteine für Anmeldung, Mail und MCP kommen aus [bausteine](#pakete-aus-bausteine).

    Die App ruft sie auf und baut nichts davon nach. Pakete importieren nichts aus `apps/`; das prüft `scripts/modulgrenzen/`.
- **Wenige Abhängigkeiten:** Jedes Paket ist Angriffsfläche und ein Update, das gepflegt werden muss. Eine neue Abhängigkeit kommt nur dazu, wenn wenige Zeilen eigener Code oder ein vorhandenes Paket nicht reichen.

    Der Pull Request nennt je Paket unter `## Neue Abhängigkeiten`, wofür es nötig ist, warum eigener Code nicht reicht, die Lizenz und wie viele Pakete es mitbringt ([Automatische Prüfungen der Regeln](mitwirken.md#automatische-prüfungen-der-regeln)).

### Pakete aus bausteine

Was auch andere Apps der Speicherstadt brauchen, liegt in [Speicherstadt/bausteine](https://github.com/Speicherstadt/bausteine), nicht in `packages/`: `@speicherstadt/einvoice` (Format der E-Rechnung, über `packages/dokumente`), `@speicherstadt/gobd-kern` (Dateispeicher, Prüfwert, Beschreibungsstandard, Sperren, Verfahrensdoku), `@speicherstadt/secrets` (Format der Verschlüsselung, für die Belegdateien), `@speicherstadt/auth-security` (Client-Adresse, Einrichtungscode, API-Tokens), `@speicherstadt/auth-baseline` (Mindestwerte für Better Auth), `@speicherstadt/mail` (SMTP und IMAP mit TLS-Pflicht), `@speicherstadt/mcp` (MCP-Endpunkt über Streamable HTTP) und `@speicherstadt/pdf` (Seiten fremder PDFs als Bild und Text mit Lage, gelesen in einem eigenen Prozess).

Jeder Merge dort legt ein Release mit der Datei an; Haben bindet sie über deren URL ein, `bun.lock` hält den Hash fest:

```bash
bun add --cwd apps/web https://github.com/Speicherstadt/bausteine/releases/download/gobd-kern-vX.Y.Z/gobd-kern.tgz
```

`einvoice` mit `--cwd packages/dokumente`.

Eine Änderung an einem dieser Pakete ist ein Pull Request an bausteine und danach einer an Haben mit der neuen Version. Eine neue Version von `@speicherstadt/gobd-kern` zählt wie eine Änderung an Siegeln: fachlich heikel und erst ein Release Candidate.

## Mitwirken

<a id="etwas-übernehmen"></a><a id="branches-titel-und-commits"></a><a id="mit-ki-werkzeugen"></a><a id="leitplanken-für-agenten"></a><a id="automatische-prüfungen-der-regeln"></a><a id="wenn-eine-prüfung-anschlägt"></a><a id="issues-schreiben"></a><a id="beiträge-annehmen"></a><a id="review"></a><a id="doku-prüfung"></a>Wie ein Beitrag entsteht und geprüft wird, steht unter [Mitwirken](mitwirken.md).

[Zurück zur Übersicht](ueberblick.md)
