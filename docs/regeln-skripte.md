---
title: "Regeln, die ein Skript prüft"
description: Alle Regeln für Code, Doku und Pull Requests, die in Haben ein Skript prüft, mit Prüfung und Wirkung.
---

# Regeln, die ein Skript prüft

Ein Fehler hält den Pull Request auf, ein Hinweis nicht. Wie du die Prüfungen startest, steht unter [Automatische Prüfungen der Regeln](mitwirken.md#automatische-prüfungen-der-regeln), was bei einer Meldung zu tun ist, unter [Wenn eine Prüfung anschlägt](mitwirken.md#wenn-eine-prüfung-anschlägt). Wie die Prüfungen im Einzelnen entscheiden und wo sie nicht hinsehen, steht in den Kommentaren der Skripte und des Pakets.

| Regel | Prüfung | Wirkung |
| --- | --- | --- |
| Module nur über `index.ts` importieren | `scripts/modulgrenzen/` in `bun run lint` | Fehler |
| Ein Modul importiert nur Module, die in `scripts/modulgrenzen/schichten.ts` vor ihm stehen, außer den Ausnahmen dort | `scripts/modulgrenzen/` in `bun run lint` | Fehler |
| Pakete importieren nichts aus `apps/` | `scripts/modulgrenzen/` in `bun run lint` | Fehler |
| Jede Seite in `e2e/seiten.spec.ts` und `e2e/barrierefreiheit.spec.ts`, außer den Ausnahmen in `.checks/pages.txt` | `checks pages` in `bun run lint` | Fehler |
| Höchstens 400 Zeilen je Datei, außer den alten in `.checks/large-files.txt`: TypeScript unter `src/` und `scripts/` ohne Tests, CSS unter `apps/*/src/`, die Typst-Vorlagen ohne die eingefrorenen in `kompatibel/` | `checks file-size` in `bun run lint` | Fehler |
| `padding*`, `margin*`, `gap`, `row-gap` und `column-gap` in `apps/web/src/**/*.css` und in `style={…}` der TSX-Dateien auf dem 4px-Raster ([DESIGN.md](https://github.com/Speicherstadt/haben/blob/main/DESIGN.md#schrift-und-abstände)), außer den alten Stellen in `scripts/raster/altstellen.json` | `scripts/raster/` in `bun run lint` | Fehler |
| Kein `let` in `.ts`, `.tsx`, `.js` und `.mjs` ohne Tests ([Konventionen](entwicklung.md#konventionen), „Funktional statt objektorientiert“), außer den alten Stellen in `.checks/let.txt` und denen mit `// let: <Grund>` direkt darüber | `checks let` in `bun run lint` | Fehler |
| Außerhalb von `packages/core` rechnet niemand ein Jahr aus einem Datum oder seine Grenzen selbst, sondern ruft die Funktionen in `packages/core/src/wirtschaftsjahr.ts` auf ([#701](https://github.com/Speicherstadt/haben/issues/701)): in den TS- und TSX-Dateien unter `apps/` und `packages/` außer `packages/core` und Tests kein `${jahr}-01-01` oder `${jahr}-12-31`, kein `.slice(0, 4)` (auf jedem Wert, nicht nur auf Datumsfeldern), kein `getFullYear()` oder `getUTCFullYear()` und kein SQL mit `extract(year …)` oder `date_part('year', …)`, außer den Ausnahmen in `scripts/jahresbezug/altstellen.json`, jede mit einem Kommentar an der Stelle (`// Kalenderjahr: …` oder `// Kein Buchungsjahr: …`) | `scripts/jahresbezug/` in `bun run lint` | Fehler |
| Höchstens 80 Zeilen je Funktion ohne Leerzeilen, außer in Tests | Biome-Regel `noExcessiveLinesPerFunction` im Editor und in `bun run lint` | Hinweis |
| Formularfelder über `Field`, mehrere Eingaben unter einem Namen über `FieldGroup`, kein eigenes Element mit der Klasse `field` | `scripts/felder/` (Biome-Regel) in `bun run lint`; dazu die Prüfung `fieldsOffComponent` im Test „Ohne axe-Verstöße (WCAG 2.2 AA), Felder und Kontrollkästchen“ in `e2e/barrierefreiheit.spec.ts` | Fehler |
| Auswahllisten über `Field`, kein `<select>` außerhalb | `scripts/felder/keine-nackte-auswahl.grit` (Biome-Regel) in `bun run lint`; Ausnahmen mit `// biome-ignore lint/plugin: Grund` | Fehler |
| Jedes `<form>` mit `noValidate`, damit der Browser keine eigene Prüfblase zeigt ([DESIGN.md](https://github.com/Speicherstadt/haben/blob/main/DESIGN.md#gesperrte-knöpfe)) | `scripts/felder/kein-form-ohne-novalidate.grit` (Biome-Regel) in `bun run lint` | Fehler |
| Ein `<form>`, das auf jede Eingabe hört, mit `beiEingabe` (`apps/web/src/lib/bei-eingabe.ts`) statt `onInput`, sonst kann eine Auswahl darin verloren gehen | `scripts/felder/kein-form-mit-oninput.grit` (Biome-Regel) in `bun run lint` | Fehler |
| Breite Tabellen (`.report-table` ohne `stack-table`) über `ScrollTable` oder in einer `ScrollBox`, `.data-table` nur in einer `ScrollBox`, kein eigenes `.table-scroll` ([DESIGN.md](https://github.com/Speicherstadt/haben/blob/main/DESIGN.md#barrierefreiheit)) | `scripts/tabellen/keine-nackte-tabelle.grit` (Biome-Regel) in `bun run lint`; Ausnahmen mit `// biome-ignore lint/plugin: Grund` | Fehler |
| Karten (`card`) ohne eigene Breite im `style` ([DESIGN.md](https://github.com/Speicherstadt/haben/blob/main/DESIGN.md#seitenbreite)) | `scripts/karten/keine-eigene-breite.grit` (Biome-Regel) in `bun run lint`; Ausnahmen mit `// biome-ignore lint/plugin: Grund` | Fehler |
| Links in einen neuen Tab nur über `NewTabLink`, kein eigenes `target="_blank"` ([DESIGN.md](https://github.com/Speicherstadt/haben/blob/main/DESIGN.md#barrierefreiheit)) | `scripts/links/neuer-tab-nur-ueber-baustein.grit` (Biome-Regel) in `bun run lint` | Fehler |
| Kein `as Cents`, `as BasisPoints`, `as Millis` oder `as Prozent` ([Einheit im Typ](entwicklung.md#konventionen)) | `scripts/einheiten/kein-as-einheit.grit` (Biome-Regel) in `bun run lint` | Fehler |
| Jede Spalte vom Typ `Cents` ist `bigint` mit `mode: "number"` ([Einheit im Typ](entwicklung.md#konventionen)) | `scripts/einheiten/pruefen.ts` in `bun run lint` | Fehler |
| Kein natives Aufklappen: `<details>` nur in `EinklappAbschnitt`, kein Dreieck (`▶`, `▸`, `▾` …) in TSX-Dateien ([DESIGN.md](https://github.com/Speicherstadt/haben/blob/main/DESIGN.md#aufklappen)), außer den alten Stellen in `scripts/aufklappen/altstellen.json` | `scripts/aufklappen/` in `bun run lint` | Fehler |
| Kein `waitForTimeout` in Playwright-Tests ([Ende-zu-Ende-Tests](entwicklung.md#ende-zu-ende-tests-mit-playwright)) | `scripts/warten/keine-feste-wartezeit.grit` (Biome-Regel) in `bun run lint` | Fehler |
| Dateien aus dem Formular einer Server Function über `formDateien`, nicht über `getAll` mit Filter auf `File` ([Dateiablage](architektur.md#dateiablage)) | `scripts/uploads/dateien-ueber-formdateien.grit` (Biome-Regel) in `bun run lint` | Fehler |
| Kein `void` vor einer Abfrage über `db` oder `tx` ([Server, Module und Abfragen](entwicklung.md#server-module-und-abfragen)) | `scripts/abfragen/kein-void-vor-abfrage.grit` (Biome-Regel) in `bun run lint` | Fehler |
| Der gemeinsame Code, den jede Seite beim ersten Aufruf zusätzlich zu ihrem eigenen lädt, bleibt bei höchstens 280 KB (brotli, [Oberfläche](entwicklung.md#oberfläche-und-belegvorlagen)) | `scripts/startcode/` nach dem Build im CI-Job `e2e-teil` | Fehler |
| Alte große Datei wächst um 20 Zeilen oder mehr (außer `schema.ts`) | PR-Regeln der Werkbank | Hinweis |
| Eine Komponente überschreitet die [Richtgröße für Props](entwicklung.md#oberfläche-und-belegvorlagen) neu oder wächst darüber hinaus | `checks pr` in der CI | Hinweis |
| Funktion über 80 Zeilen neu oder gewachsen, außer in Tests | PR-Regeln der Werkbank, gezählt wie die Biome-Regel | Hinweis |
| Seite unter `docs/` wächst über 8.000 Wörter oder darüber um 300 und mehr ([Seiten der Doku](entwicklung.md#befehle)) | PR-Regeln der Werkbank | Hinweis |
| Absatz oder Listenpunkt unter `docs/` (ohne ADRs) mit mehr als 100 Wörtern, neu oder geändert ([Befehle](entwicklung.md#befehle), „Kurz halten“) | PR-Regeln der Werkbank | Hinweis |
| Titel `Bereich: was sich ändert`, `(#Issue)` für jedes Issue aus `Umgesetzt` (fehlt eins aus `Refs`: Hinweis) | PR-Regeln der Werkbank | Fehler |
| Issues mit `Umgesetzt #…` oder `Refs #…`, nicht `Closes` oder `Fixes` | PR-Regeln der Werkbank | Fehler |
| Doku zum geänderten Verhalten | PR-Regeln der Werkbank: Code unter `apps/web/src`, `apps/firmenportal/src` oder `packages/*/src` ohne Änderung in `docs/` | Hinweis |
| Bugfix beginnt mit einem Test | PR-Regeln der Werkbank: `fix`-Commit ohne geänderten Test | Hinweis |
| [Nötige Prüfungen](mitwirken.md#welche-prüfungen-nötig-sind) mitbringen | PR-Regeln der Werkbank: Pull Request außerhalb des Entwurfs von jemandem ohne Schreibrecht, nennt `tdd-review` und `doku-pruefen` nach den geänderten Dateien | Hinweis |
| Neue Abhängigkeit nur mit Begründung ([Konventionen](entwicklung.md#konventionen), „Wenige Abhängigkeiten“) | PR-Regeln der Werkbank: neues Paket in einer `package.json` (auch von `devDependencies` nach `dependencies`); ohne den Paketnamen unter `## Neue Abhängigkeiten` in der Beschreibung Fehler | Hinweis, ohne Begründung Fehler |
| [Sicherheitsprüfung](mitwirken.md#welche-prüfungen-nötig-sind) | PR-Regeln der Werkbank: Workflows, Container, neue Pakete und die Pfade aus `sicherheit` in `.github/werkbank.json`; Rechte und Geheimnisse erkennen sie nicht | Hinweis |
| Fachlich heikle Pfade: Merge erst nach „OK“ des Maintainers ([Wer mergt was](mitwirken.md#wer-mergt-was)) | PR-Regeln der Werkbank: `heikel` und `heiklePakete` in `.github/werkbank.json` | Hinweis |
| Skills: Beschreibung höchstens 320 Zeichen, Hauptteil höchstens 1.500 Wörter (außer erzeugten), jede Datei unter `references/` in `SKILL.md` genannt und vorhanden; `CLAUDE.md` und `AGENTS.md` höchstens 10.000 Zeichen, jeder Skill in `AGENTS.md` genannt ([Befehle](entwicklung.md#befehle), „Skills“) | `scripts/skills/` in `bun run lint` | Fehler |
| Jedes Feld der Belegvorlagen im Feldvertrag, mit Beschreibung | `layout-schema.test.ts` in `bun run test` | Fehler |
| Kein Feld einer Version fällt weg, wird umbenannt oder wechselt den Typ | `layout-schema.test.ts` gegen `layout-schema.v<n>.json` | Fehler |
| Alte Layouts ergeben mit heutigen Daten ein PDF | `layout-kompatibel.test.ts` mit `templates/kompatibel/` | Fehler |
| Skill `belegvorlage` und Feldtabellen aktuell | `layout-anleitung.test.ts` | Fehler |
| Eyebrow der Menüseiten ist `menueGruppe(…)`, nicht von Hand getippt | `menue-gruppe.test.ts` in `bun run test` | Fehler |
| Doku baut ohne Warnung | Workflow „Docs“ auch im Pull Request | Fehler |
| Jede Seite in `docs/` mit `description:` im Front Matter | Workflow „Docs“ (`docs.yml`) | Fehler |
| Leerzeile vor jeder Liste in `docs/` ([Seiten der Doku](entwicklung.md#befehle), „Listen“) | `scripts/doku-listen/` im Workflow „Docs“ | Fehler |
| Jede versiegelte, nur anhängbare oder gegen Löschen gesperrte Tabelle und jede, deren Löschen das Audit-Log aufzeichnet, hat einen Trigger vor `TRUNCATE` | `apps/web/src/server/db/truncate.test.ts` in `bun run test` (mit Postgres) | Fehler |
| Jede nur anhängbare Tabelle hat ein Siegel oder steht mit Audit-Trigger in `haben_audited_append_only_tables()` | `apps/web/src/server/modules/auswertungen/integrity-anhaengbar.test.ts` in `bun run test` (mit Postgres) | Fehler |
