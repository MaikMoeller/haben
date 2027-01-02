---
title: "Anlagen aus anderer Buchhaltung übernehmen"
description: >-
  Anlagen aus Lexware Office, sevDesk oder einer Liste mit Restbuchwert übernehmen, auch beim Wechsel unter dem Jahr
  und bei degressiver AfA.
---

# Übernahme aus einer anderen Buchhaltung

Aus Lexware Office und den meisten anderen Programmen kommt kein Anlagenverzeichnis über die Schnittstelle. Aus sevDesk holt Haben das Anlagenverzeichnis selbst ([Umzug aus sevDesk](sevdesk-anlagen.md#schritt-4-anlagen-übernehmen)).

## So gehst du vor

Öffne das Verzeichnis im bisherigen Programm und trage je Anlage in Haben unter **Anlagen › Anlage übernehmen** ein:

| Feld | Woher |
|---|---|
| Bezeichnung, Art, Abschreibung, Nutzungsdauer | wie in der bisherigen Buchhaltung |
| Anschaffungsdatum und Anschaffungskosten | aus dem Anlagenverzeichnis; netto, ohne Vorsteuerabzug einschließlich der Umsatzsteuer |
| Erster Tag in Haben | in der Regel der 01.01. des ersten Jahres, das du in Haben buchst; ein Monatserster oder der Anschaffungstag |
| Restbuchwert zum Vortag | Buchwert am Tag davor, beim 01.01. der 31.12. des Vorjahres laut bisheriger Buchhaltung |

Ab dem Monat des ersten Tages in Haben schreibt Haben den Restbuchwert über die restliche Nutzungsdauer ab.

Beispiel: Ein Auto für 36.000 € vom März 2024 mit sechs Jahren Nutzungsdauer hat zum 01.01.2026 noch 50 Monate. Bei einem Restbuchwert von 25.000 € sind das 6.000 € im Jahr.

## Viele Anlagen auf einmal

Unter **Einstellungen › Import** (**Was importieren?** „Anlagen“) übernimmst du sie aus einer Liste, mit denselben Regeln und einem ersten Tag in Haben für die ganze Datei ([CSV-Import](csv-import-anlagen.md#anlagen)).

## Was du nicht übernehmen musst

Voll abgeschriebene Anlagen, GWG aus Vorjahren und Computer mit einjähriger Nutzungsdauer musst du nicht übernehmen.

Ausnahme: Fährst du einen solchen [Firmenwagen](anlagen-firmenwagen.md) oder ein solches [Fahrrad](anlagen-fahrrad.md) weiter privat, übernimm die Anlage mit Restbuchwert 0 €, sonst fehlt die Privatnutzung.

## Wechsel unter dem Jahr

Eine Anlage, die im Wechseljahr vor dem ersten Tag in Haben angeschafft wurde, steht samt Vorsteuer schon in der alten Buchhaltung. Buche sie nicht als Beleg, sondern übernimm sie einzeln:

- linear oder als GWG,
- mit dem Anschaffungstag als erstem Tag in Haben,
- und den Anschaffungskosten als Restbuchwert.

Haben schreibt dann ab dem Anschaffungsmonat ab. Der CSV-Import nimmt nur Anlagen vor seinem ersten Tag in Haben.

## Degressive und Elektro-AfA

Haben übernimmt sie nur zum 01.01. eines Jahres nach der Anschaffung und nur, wenn der Restbuchwert zum eigenen Plan passt (bis 1 € Rundung je Jahr).

- **Abweichender Restbuchwert:** Er heißt meist, dass die bisherige Buchhaltung anders gerechnet oder schon zur linearen AfA gewechselt hat. Dann lehnt Haben ab und nennt den rechnerischen Wert.

    Du übernimmst die Anlage linear mit Restbuchwert und Restnutzungsdauer, was rechtlich der Wechsel nach § 7 Abs. 3 EStG ist.
- **Schon gewechselt:** Hat die bisherige Buchhaltung schon gewechselt, trägst du beim linearen Übernehmen zusätzlich **Linear ab Jahr** ein.

## Datum, Ändern, Eröffnung

Anschaffungsdatum, erster Tag in Haben und Abgang gehen bis zum 31.12.2100. Ein späteres Datum ist fast immer ein Tippfehler, etwa 2206 statt 2026; Haben meldet es am Feld.

Auch ein Beleg mit der Kategorie **Anlagegut** lässt sich mit einem späteren Tag nicht buchen.

Eine schon übernommene Anlage, deren Anschaffungsdatum oder erster Tag in Haben danach liegt, steht in keinem Jahr der Liste: Öffne sie über die Suche und trag das richtige Datum ein.

Solange nichts gebucht ist, lässt sich eine übernommene Anlage ändern und löschen. Mit der ersten AfA-Buchung bucht Haben auch die Eröffnung:

```
0320 Pkw   25.000,00   an  9000 Saldenvorträge Sachkonten   25.000,00   (zum ersten Tag in Haben)
```
