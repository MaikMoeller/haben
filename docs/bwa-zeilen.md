---
title: "BWA: Zeilen aufschlüsseln und Export"
description: >-
  Was in einer Zeile steckt, warum sie sich ändert, was die BWA anders zählt als die EÜR und wie du sie als CSV oder PDF lädst.
---

# Zeilen aufschlüsseln

## Was in einer Zeile steht

Ein Klick auf eine Zeile mit Beträgen zeigt darunter, was darin steht: die Zahlungen mit Datum, Betrag und Link zur Rechnung oder zum Beleg, die Abschreibungen je Anlage.

Die Kontonummer führt zum Kontenblatt; das zeigt die Buchungen nach Buchungsdatum, nicht nach Zahlung.

## Warum?

Mit einem Vergleich steht über den Zahlungen einer geöffneten Zeile „Warum?“: die Abweichung der Zeile nach Kontakt (Kunde der Rechnung bzw. Lieferant des Belegs), bei Abschreibungen und Privatnutzung nach der 1-%-Regel nach Anlage bzw. Fahrzeug.

Die fünf größten stehen einzeln, der Rest als „übrige“.

Zusammen ergeben sie genau die Abweichung der Zeile.

**neu** heißt: im Vergleich keine Zahlung mit dem Kontakt, **weggefallen**: jetzt keine, sonst **gestiegen** oder **gesunken**.

Die Spalte „Vorgänge“ zeigt Anzahl und Betrag je Zahlung („3 × 240,00 € statt 1 × 90,00 €“). Vorgänge ohne Kontakt stehen beim Kontakt mit gleichem Namen oder gleicher USt-IdNr., sonst unter „Ohne Kontakt“.

Ein KI-Assistent liest dieselbe Auswertung samt „Warum?“ über das Werkzeug `bwa` ([KI-Assistenten](ki-assistenten-werkzeuge.md#werkzeuge)).

## Anders als die EÜR

Anders als die EÜR zählt die BWA nicht abziehbare Ausgaben (30 % der Bewirtung, Geschenke über 50 €, Gewerbesteuer, nicht abziehbare Nebenleistungen) als Kosten, denn bezahlt sind sie trotzdem.

Die Zeile „nicht abziehbare Ausgaben“ darunter führt zum Gewinn laut EÜR. Eine Umsatzsteuer-Vorauszahlung, die die EÜR dem Vorjahr zurechnet ([Vorauszahlung um den Jahreswechsel](auswertungen-jahreswechsel.md#umsatzsteuer-vorauszahlung-um-den-jahreswechsel)), steht in der BWA am 31. Dezember des Vorjahres.

## Grenze

In EÜR-Jahren stehen Zinserträge und andere steuerfreie Einnahmen bei den Erlösen, weil die EÜR sie in einer Zeile mit den steuerfreien Umsätzen führt.

## Export

**CSV** und **PDF** (A4 quer) im Kopf laden genau die gezeigte Auswertung herunter, auch für die Steuerberatung. Die Datei enthält:

- Kopf mit Firma, Versteuerung (oder „Kleinunternehmer“), Zeitraum, Vergleich und Stand,
- Kennzahlen und Tabelle,
- den Kontennachweis je Zeile mit Konten und Beträgen (vereinnahmte Umsatzsteuer aus Rechnungen von Haben auf „Umsatzsteuer“ statt auf „Umsatzsteuer nicht fällig“; was aus dem Anlagenverzeichnis kommt, je Anlage),
- am Ende die Hinweise.

Die Zahlen sind vorläufig; was später gebucht wird, ändert sie.

Beim Vergleich mit dem Plan steht in beiden Dateien zusätzlich ein Block **Planherkunft**: Je Bestandteil nennt er die BWA-Zeile, die Herkunft (etwa „Bisherige Buchungen 2025“ oder „Dauerbelege“), eine optionale Bezeichnung und den Planbetrag im gewählten Zeitraum. Die Reihenfolge folgt den exportierten BWA-Zeilen, innerhalb einer Zeile der Reihenfolge ihrer Bestandteile. Herkünfte ausgeblendeter Zeilen fehlen ebenfalls; mit „Leere Zeilen anzeigen“ erscheinen sie in Formreihenfolge. Nullbeträge auf exportierten Zeilen werden nicht unterdrückt; auch eine ausdrücklich von Hand geplante 0 und Planzeilen, deren Monate sich auf 0 ausgleichen, bleiben als Herkunft sichtbar.

Entfällt ein gewählter Vergleich, etwa nach einem Wechsel der Gewinnermittlung, steht das im Kopf („Vorjahreszeitraum entfällt, siehe Hinweise“ beziehungsweise mit der anderen Vergleichsart), und der Grund steht am Ende bei den Hinweisen. Das gilt für Vorjahr, Vorperiode und Plan.

Die CSV hat das [CSV-Format der Exporte](exporte-inhalt.md#csv-format), Prozente stehen als Zahl mit zwei Nachkommastellen. Die Datei heißt nach Zeitraum und Betrieb, etwa `BWA-2026-Q1-Muster-GmbH.csv`.
