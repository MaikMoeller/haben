---
title: "Entscheidung: Die Suche bleibt in PostgreSQL"
description: >-
  Entscheidung zu #1051: Die Schnellsuche bleibt in PostgreSQL statt in einem eigenen Suchdienst; Messwerte mit den
  Mengen aus #617, Regeln für schnelle Abfragen und wann neu bewertet wird.
---

# Entscheidung: Die Suche bleibt in PostgreSQL

**Status:** umgesetzt mit dem Pull Request zu [#1051](https://github.com/Speicherstadt/haben/issues/1051).
**Bezug:** [Schnellsuche](../architektur.md#schnellsuche), [Suchen](../suche.md), [#617](https://github.com/Speicherstadt/haben/issues/617) (Technik der Schnellsuche), [#1038](https://github.com/Speicherstadt/haben/pull/1038) (erste Messwerte), [#2075](https://github.com/Speicherstadt/haben/issues/2075) (Positionen und Texte), [#2160](https://github.com/Speicherstadt/haben/issues/2160) (Textebene der PDFs).

**Anlass:** Mit jedem neuen Bereich kam die Frage, ob ein eigener Suchdienst (Elasticsearch, Meilisearch, Typesense, Redis Search o. Ä.) besser wäre.

**Entscheidung:**

- **Kein eigener Suchdienst.** Die Schnellsuche fragt die Tabellen selbst ab: Trigramm-Indizes (`pg_trgm`) über `haben_unaccent` für Text, btree-Indizes für Betrag und Datum. Ein Suchdienst bräuchte eine Kopie der Finanz- und Personendaten außerhalb der gesperrten Datenbank. Diese Kopie kann vom Stand der Datenbank abweichen (GoBD), braucht eigene Rechte für die Steuerberatung, eigenes Backup und eigene Verschlüsselung, und auf einem kleinen Server stünde sie neben PostgreSQL im Wettbewerb um dieselben Kerne. Auch eine Erweiterung wie ParadeDB (`pg_search`) kommt nicht in Frage: Sie steckt nicht im offiziellen Image, Haben müsste je Version von PostgreSQL ein eigenes bauen (#617).
- **Ziel:** p95 unter 100 ms je Eingabe mit den Mengen aus #617 und #1038: 5.000 Kontakte, 10.000 Rechnungen mit je drei Positionen, 2.000 Angebote, 20.000 Belege mit Positionen, 100.000 Bankumsätze und 100.000 Buchungen. Gemessen wird allein und mit zwei Nutzern gleichzeitig.
- **Nächtliche Prüfung** (Nachtrag, 28.12.2026, #4071): Damit das Ergebnis nicht am Tempo des Runners hängt, misst `search-messung.test.ts` im selben Lauf eine feste Bezugsabfrage ohne Tabellen. Das p95 jeder Eingabe muss unter dem Fünffachen des p50 der Bezugsabfrage bleiben; das sind rund 100 ms, wo die Bezugsabfrage 19 ms braucht. Mit zwei Nutzern läuft auch sie doppelt; auf wenigen Kernen ist die Grenze dort weiter.
- **Regeln für die Abfragen**, die das Ziel halten:
    - Jede Bedingung trifft einen Index, auch das Datum, wo die Tabelle groß werden kann.
    - Bedingungen über eine andere Tabelle (Ansprechpartner, Positionen, Buchungszeilen) stehen nicht im `OR`, sondern als eigene Abfrage von Ids (`inEinerVon` in `lib/search.ts`). Ein `OR` mit Unterabfrage lässt PostgreSQL jede Zeile der Tabelle lesen und mit `haben_unaccent` prüfen.
    - Trifft ein Teil sehr viele Zeilen, etwa ein Konto wie 1200 in fast jeder Buchung, holt er nur die neuesten so vielen, wie die Suche zeigt.

**Messung** (`apps/web/src/server/functions/search-messung.test.ts`, je Eingabe 40 Läufe, p95 in ms). Jede zweite Rechnung ist festgeschrieben, genau 1.190,00 € steht in 1 % der Rechnungen und Belege und in 1 ‰ der Umsätze und Buchungen; vor der Messung prüft der Test, dass jede Eingabe in ihren Gruppen trifft. Beide Läufe auf derselben VM, die Datenbank auf 2 CPUs begrenzt. „Vorher“ ist `main` ohne [#2203](https://github.com/Speicherstadt/haben/pull/2203) (Suche in Positionen und Texten), „nachher“ der Stand mit #2203 und den Optimierungen aus #1051.

| Eingabe | vorher allein | vorher zwei Nutzer | nachher allein | nachher zwei Nutzer |
| --- | ---: | ---: | ---: | ---: |
| „Bergblick 42“ (seltener Text) | 30 | 78 | 5 | 25 |
| „Gegenseite 42“ (häufiger Text) | 29 | 82 | 5 | 41 |
| „Objekt Nord“ (Text in Positionen) | 29 | 76 | 20 | 70 |
| „Treppenhaus streichen“ (langer Text in Positionen) | 30 | 79 | 20 | 69 |
| „4930“ (Ziffern, ein Konto in jeder Buchung) | 62 | 114 | 6 | 18 |
| „1.190,00“ (Betrag) | 30 | 41 | 5 | 7 |
| „14.11.2024“ (Datum) | 46 | 97 | 4 | 6 |
| „xyzxyz“ (kein Treffer) | 28 | 75 | 3 | 6 |
| „Objekt Nord“, Steuerberatung | 15 | 18 | 15 | 65 |

Vorher durchsuchte die Suche keine Positionen; „Objekt Nord“ fand dort also nichts, und die Steuerberatung fragte weniger ab. Teilen sich App und Datenbank insgesamt nur 2 CPUs, lag `main` bei den Ziffern bis 249 ms. Die Zeit ging vor allem an drei Stellen verloren: Datum ohne Index bei Rechnungen und Belegen, das `OR` mit Unterabfrage bei Kontakten und Rechnungen, und das Sammeln aller Buchungen eines häufigen Kontos.

**Neu bewerten,** wenn eines davon eintritt:

- p95 über 100 ms mit den Mengen aus #617, nachdem Index und Abfrage geprüft sind;
- unscharfe Suche (Tippfehler, Synonyme) wird ausdrücklich gewünscht.

Langer Text wie die Textebene der PDFs (#2160) wird zuerst in PostgreSQL gelöst, mit `tsvector`; die Wahl gegenüber Trigrammen hält #2160 in einer eigenen Entscheidung fest ([Entscheidung](suche-pdf-text.md)).

Die Messung wiederholen: siehe [Tests](../entwicklung.md#tests), `HABEN_SUCHMESSUNG`.
