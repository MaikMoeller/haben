---
title: "Liquiditätsvorschau: dein Kontostand voraus"
description: >-
  Erwarteter Kontostand der nächsten Wochen und Monate aus offenen Posten, Steuern, Löhnen und eigenen
  Planposten, mit Tiefpunkt und Rücklage.
---

# Liquiditätsvorschau

Die Liquiditätsvorschau (**Auswertungen › Liquidität**) zeigt, wie sich der Kontostand in den nächsten 4 oder 13 Wochen bzw. 6 oder 12 Monaten entwickelt.

Du siehst Kontostand heute, Tiefpunkt mit Datum, Stand am Ende und Rücklage, dazu die Kurve je Tag und eine Tabelle je Woche bzw. Monat.

Ein Klick auf einen Zeitraum zeigt seine Posten mit Sicherheit und Link zur Quelle. Die Vorschau rechnet nur und bucht nichts; die Steuerberatung sieht sie auch.

## So liest du die Vorschau

1. Prüfe die Hinweise oben. Fehlende Kontostände und nicht zugeordnete Umsätze verfälschen das Bild.
2. Sieh dir Tiefpunkt und Stand am Ende an.
3. Klick auf einen Zeitraum, um zu sehen, was darin steht.
4. Trag Erwartetes, zu dem es noch keine Rechnung, keinen Beleg und keinen Vertrag gibt, als [Planposten](liquiditaet-planposten.md) ein.

## Kontostand am Start

**Start** ist die Summe der Kontostände aus dem letzten Kontoauszug oder Abruf; nennt der keinen, gilt der [letzte Kontostand der Bank](bank-konten.md) plus die Umsätze danach. Es zählen:

- Geschäfts-, Steuer- und Zahlungsdienstleisterkonten,
- [Kreditkarten](bank-kreditkarte.md) (ihr Saldo, meist eine Schuld).

Beim [Zahlungsdienstleister](bank-auszahlungen.md#saldo-und-anfangsbestand) und bei einem Bankkonto ohne Salden im Auszug zählt der [Anfangsbestand](bank-von-hand.md#anfangsbestand) plus die Umsätze danach. Rücklagekonten stehen nur daneben, private, ausgeschlossene und [stillgelegte](bank-konto-entfernen.md#konto-stilllegen) Konten zählen nicht.

Ein Hinweis oben nennt:

- Konten ohne Saldo, etwa aus Dateien ohne Kontostand,
- Stände, die älter als drei Tage sind,
- Konten, deren letzter Import [keinen Kontostand nennt](bank-konten.md): von wann der Stand der Bank ist, bis wann Haben die Umsätze danach eingerechnet hat und ob ein Auszug fehlt,
- Zahlungsdienstleister ohne Anfangsbestand,
- noch nicht zugeordnete Umsätze: Deren Rechnung oder Beleg steht sonst noch als offen in der Vorschau.

## Als CSV und PDF herunterladen

**CSV** und **PDF** im Kopf der Seite laden genau die gezeigte Ansicht herunter, ohne Dialog: mit dem gewählten Horizont, den Schaltern und einem offenen Szenario. Die Summen stimmen mit der Seite überein. In der Datei stehen nacheinander:

- im Kopf die Firma, der Horizont, der Stand, die Annahmen (überfällige Forderungen, Skonto-Termin, Zahlungsverhalten) und das Szenario,
- die Kennzahlen,
- die Tabelle je Woche oder Monat mit einer Gesamt-Zeile,
- alle Posten mit Datum, Text, Quelle, Sicherheit und Betrag,
- die Hinweise.

Das PDF ist quer auf A4, die CSV im [CSV-Format der Exporte](exporte-inhalt.md#csv-format). Auch die [Steuerberatung](steuerberatung.md) kann beide Links abrufen.

Den Export des Rückblicks beschreibt die [Rückblick-Doku](liquiditaet-rueckblick.md#als-csv-und-pdf-herunterladen).

## Wobei brauchst du Hilfe?

<div class="grid cards" markdown>

- :material-file-document-edit-outline: **[Was eingerechnet wird](liquiditaet-posten.md)**

    Alle Posten mit Termin und Sicherheit.

- :material-book-edit-outline: **[Planposten](liquiditaet-planposten.md)**

    Eigene Zahlungen eintragen.

- :material-map-outline: **[Szenarien](liquiditaet-szenarien.md)**

    Kunde zahlt später, Zahlungsverhalten.

- :material-bank-outline: **[Steuer-Rücklage](liquiditaet-ruecklage.md)**

    Wie viel du zurücklegen solltest.

</div>

Außerdem: [Mindestbestand](liquiditaet-mindestbestand.md), [Rückblick](liquiditaet-rueckblick.md), [Grenzen](liquiditaet-grenzen.md), [Steuern](liquiditaet-steuern.md), [Nachzahlung der Vorjahre](liquiditaet-nachzahlung.md), [Darlehen und Löhne](liquiditaet-loehne.md), [Abschläge](liquiditaet-abschlaege.md), [Rest des Plans](liquiditaet-planrest.md).

Ein KI-Assistent liest dieselbe Vorschau samt Mindestbestand-Warnung und Planposten über das Werkzeug `liquiditaet` ([KI-Assistenten](ki-assistenten-werkzeuge.md#werkzeuge)).
