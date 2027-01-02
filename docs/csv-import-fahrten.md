---
title: "CSV-Import: Fahrten ins Fahrtenbuch übernehmen"
description: >-
  Fahrten aus einer Fahrtenbuch-App oder Tabelle per CSV übernehmen: Spalten, Fahrzeuge, was Haben
  wiedererkennt, überspringt und ablehnt.
---

# Fahrten

So läuft der Import mit Vorschau und Dubletten: [CSV-Import](csv-import.md#so-gehst-du-vor).

Fahrten aus einer App oder Tabelle übernimmst du damit ins [Fahrtenbuch](fahrtenbuch.md), mit denselben Regeln wie beim Eintragen von Hand.

> [!WARNING]
> Eine veränderbare Tabelle, etwa aus Excel oder Calc, wird durch den Import nicht zum ordnungsgemäßen Fahrtenbuch. Für den Privatanteil nach den tatsächlichen Kosten ([§ 6 Abs. 1 Nr. 4 Satz 3 EStG](https://www.gesetze-im-internet.de/estg/__6.html)) reicht sie auch danach nicht: [Gründe und Quellen](fahrtenbuch.md#fahrten-aus-einer-app-oder-tabelle).

| Feld | Spaltennamen, die Haben vorschlägt | Prüfung |
| --- | --- | --- |
| Kennzeichen | Kennzeichen, Amtliches Kennzeichen | Ein Fahrzeug in Haben, Leerzeichen und Bindestriche sind egal |
| Beginn, Ende | Beginn, Start, Datum; Ende, Enddatum | Beginn ist Pflicht, `TT.MM.JJJJ`, `JJJJ-MM-TT` oder `TT.MM.JJ` als 20xx. Ohne Ende gilt der Tag des Beginns |
| Kilometerstand zu Beginn und am Ende | Kilometerstand Beginn, km von; Kilometerstand Ende, km bis | Pflicht, ganze Kilometer wie `48254` oder `48.254`. Bei Art Kilometerstand genügt der Stand zu Beginn |
| Art | Art, Fahrtart | Geschäftlich, Betrieblich, Arbeitsweg, Privat oder die Bezeichnungen aus Haben, auch Kilometerstand |
| Ziel, Zweck | Ziel, End-Adresse; Zweck, Anlass | Pflicht bei betrieblichen Fahrten |
| Geschäftspartner, Umweg | Geschäftspartner, Partner, Kunde; Umweg | |
| Storniert am | Storniert am | Zeilen mit einem Eintrag überspringt Haben |

Zu einer Privatfahrt speichert Haben nur Tage und Kilometer, zu einem Arbeitsweg dazu das Ziel. Andere Angaben aus der Datei, etwa Adressen privater Fahrten, bleiben draußen.

## Mehrere Fahrzeuge in einer Datei

Haben ordnet jede Fahrt über das Kennzeichen zu. Leg die Fahrzeuge vorher im Fahrtenbuch an; der Import legt keine an.

Ohne Spalte für das Kennzeichen wählst du unter **Spalten zuordnen** ein Fahrzeug für die ganze Datei. Das geht auch, wenn zwei aktive Fahrzeuge dasselbe Kennzeichen haben: Stell **Kennzeichen** auf „nicht übernehmen“.

## Erst ein Quartal, später das ganze Jahr

Du kannst denselben Zeitraum mehrmals hochladen. Eine Fahrt mit gleichem Kennzeichen, gleichen Tagen, Kilometerständen und gleicher Art steht als „Gibt es schon“ in der Vorschau und wird übersprungen, auch wenn sie bei einem archivierten Fahrzeug steht. Stornierte Einträge zählen nicht.

Auch den [CSV-Export](fahrtenbuch.md#export) von Haben liest der Import wieder ein. Er nennt kein Kennzeichen, das Fahrzeug wählst du dabei selbst.

## Was der Import nicht übernimmt

Diese Zeilen überspringt Haben, in der Vorschau stehen sie mit Grund als **Ohne Eintrag**:

- **Fahrten mit 0 km**, wie sie Apps bei kurzen Strecken runden, auch betriebliche: Wie von Hand braucht eine Fahrt mindestens einen Kilometer. An Kilometern und Anteil ändert sich nichts, die Fahrt selbst steht aber nur in deiner App.
- **Stornierte Einträge und Lücken** aus dem Export von Haben.

Diese lehnt es als Fehler ab, vorhandene Einträge bleiben, wie sie sind:

- **Widerspruch zum Fahrtenbuch:** Kilometer überschneiden sich, die Tage passen nicht zur Reihenfolge, oder dieselbe Fahrt steht schon mit anderer Art da. Die Vorschau nennt den Eintrag. Ist er falsch, [stornierst](fahrtenbuch.md#korrigieren) du ihn und lädst die Datei noch einmal hoch.
- **Widerspruch in der Datei:** Passen zwei sonst fehlerfreie Zeilen nicht zueinander, übernimmt Haben keine von beiden und nennt jeweils die andere.

## Datei und App aufbewahren

Haben zeigt zu jeder Fahrt den Tag des Imports und nach mehr als sieben Tagen **Spät erfasst** ([Korrigieren](fahrtenbuch.md#korrigieren)). Wann du sie wirklich aufgezeichnet hast, zeigt nur die App. Heb deshalb die Aufzeichnung dort und die importierte Datei auf.
