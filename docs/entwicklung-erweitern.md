---
title: "Entwicklung: Projektstruktur und Erweiterungen"
description: >-
  Wo im Repository was liegt und wie ein neues Bankformat, ein neuer Zahlungsdienstleister oder eine
  Ausgabenkategorie dazukommt.
# Für Entwickler: nicht in der Suche der Website (entwicklung-befehle.md, „Navigation und Suche“)
search:
  exclude: true
---

# Projektstruktur und Erweiterungen

## Projektstruktur

Pakete, Apps und Module im Server mit ihren Grenzen stehen unter [Architektur: Pakete und Apps](architektur.md#module) und [Module im Server](architektur-module.md). Daneben:

| Pfad | Inhalt |
| --- | --- |
| `scripts/modulgrenzen/` | Prüfung der Modulgrenzen, läuft mit `bun run lint` |
| `scripts/jahreswerte/` | Prüfung der amtlichen Jahreswerte, Normen und ERiC-Version für den Workflow „Jahreswerte prüfen“ |
| `scripts/auslandspauschalen/` | Liest die Auslandspauschalen aus dem PDF des BMF-Schreibens (Skill `jahreswerte`) |
| `deploy` | Compose, Quadlets, Caddyfile, Startskript, Befehl `haben` im Image (`haben.sh`); `deploy/backup`: Backup-Image auf dem gemeinsamen Image aus Bausteine, mit Habens Skripten `ablegen`, `einspielen`, `pruefen` und `melden`; `deploy/instanzen`: Werkzeug für mehrere Instanzen (mit Quadlets in `quadlets/`; TypeScript, läuft mit Bun ohne `bun install`, nur `node:`-Module und Bun) |
| `docs`, `website` | Diese Dokumentation und ihre Website; auf `main` baut `.github/workflows/docs.yml` sie nach `DOKU_URL`, ohne die Variable nach https://haben.app/ |

## Neues Bankformat

Die Parser liegen in `packages/import/src/`. Ohne eigenen Parser liest Haben eine CSV über die [Spaltenzuordnung](bank-spaltenzuordnung.md) (`bank-zuordnung/`); ein eigener Parser lohnt sich für verbreitete Banken und für alles, was eine Zuordnung nicht kann: eigene IBAN und Kontostand aus dem Kopfblock, Referenzen aus einem Buchungstext.

1. Eigene Datei anlegen, z. B. `meinebank.ts`, mit einer Erkennungsfunktion für die Kopfzeile (`isMeinebankHeader`) und einem Parser, der ein `ParsedStatement` liefert. `dkb.ts` und `n26.ts` sind gute Vorlagen; Hilfen für Beträge, Datum und IBAN stehen in `text.ts`, `table.ts` und `common.ts`.
2. Das Format in `StatementFormat` in `types.ts` ergänzen.
3. In `parse.ts` die Erkennung in `detect()` und den Fall in `parseStatement()` eintragen. Erkannt wird am Inhalt, nicht am Dateinamen.
4. Eine anonymisierte Beispieldatei unter `packages/import/test-fixtures/` ablegen und Tests in `parse.test.ts` ergänzen, auch für die Deduplizierung.

Das Format wird als Text in `bank_imports.format` gespeichert. Eine Migration braucht es trotzdem: Das Format kommt in die Liste der Dateiformate in `haben_bank_duplicate_import_blocked`; die Funktion übernimmst du aus der neuesten Migration, die sie ändert (`git grep -l "FUNCTION haben_bank_duplicate_import_blocked" apps/web/drizzle`, die letzte Datei), denn jede ersetzt sie samt der ganzen Liste. Sonst lassen sich zwei gleiche Zeilen derselben Datei nicht von Hand als Dublette markieren.

Den Sollbestand ziehst du nach, wie unter [Migrationen](entwicklung-migrationen.md#migrationen) beschrieben. Liefert die Datei keine eigene IBAN, muss das Konto vor dem Import angelegt werden (wie bei N26).

## Neuer Zahlungsdienstleister

Ein Zahlungsdienstleister mit API läuft über die gemeinsame Anbindung im Modul `zahlungsdienstleister` ([#1729](https://github.com/Speicherstadt/haben/issues/1729)): Client und Lieferung in `packages/import/src/<anbieter>/`, ein Adapter nach dem Vertrag in `adapter.ts` und sein Eintrag in `anbieter.ts`. Tabelle, Zeitplan und Einstellungen nehmen ihn ohne Migration auf; dazu kommt er in einige feste Listen (`PAYMENT_PROVIDERS`, interne Quellen, Formatnamen). Die Schritte stehen im Skill [`anbindung-hinzufuegen`](https://github.com/Speicherstadt/haben/blob/main/.agents/skills/anbindung-hinzufuegen/SKILL.md).

## Neue Ausgabenkategorie

Die Kategorien stehen in `EXPENSE_CATEGORIES` in `packages/core/src/kontenplan.ts`, je mit Bezeichnung, Aufwandskonto für SKR03 und SKR04 und unter `nicht` dem, was für sie nicht gilt (leer: alles gilt; die Gründe stehen bei `KategorieEigenschaft`):

- `aufwand`: Betriebsausgabe in EÜR und BWA
- `direkt`: unter „Direkt buchen“ ohne Beleg
- `eigenesKonto`: Elternkategorie eines eigenen Kontos
- `dauerbeleg`: Vorlage für Dauerbelege

Für einen einzelnen Gegenstand setzt der Steckbrief zusätzlich `gegenstand: true`. Daran erkennt Haben, wann beim [Privatanteil](belege-privatanteil.md) die Mindestnutzung für den Vorsteuerabzug gilt.

Ein neuer Eintrag erscheint automatisch in der Auswahl am Beleg, in der Anweisung für die KI-Auslesung, im Journal und in der EÜR. Ist er Aufwand, verlangt der Typecheck seine Zeile der Anlage EÜR (`EUER_CATEGORY_FIELDS` in `jahreserklaerung/annual.ts`) und seine Position in der E-Bilanz (`KATEGORIEN` in `ebilanz.ts`).

Die Kategorie steht als Text am Beleg, eine Migration ist nicht nötig. Für aus Lexware Office übernommene Belege kannst du in `apps/web/src/server/modules/archiv/legacy-open.ts` (`CATEGORY_HINTS`) ein Suchmuster ergänzen. Die Kontonummern stimmst du mit der Steuerberatung ab.
