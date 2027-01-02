---
title: "Die Seite „Konten“: Salden und Kontenblatt"
description: >-
  Kacheln, Saldenliste und Kontenblatt in Haben lesen, als CSV herunterladen und verstehen, wie Eröffnung und
  Stornos zählen.
---

# Die Seite „Konten“

Unter **Konten** stehen oben Kacheln, darunter die [Saldenliste](#saldenliste). Ein Klick auf ein Konto öffnet das [Kontenblatt](#kontenblatt).

## Die Kacheln

- Bankstand laut Buchungen.
- Forderungen und Verbindlichkeiten.
- Fällige Umsatzsteuer nach Vorsteuer und Vorauszahlungen, auch nach der [Umbuchung im Abschluss](umsatzsteuer-rundung.md#umbuchung-der-steuerkonten-im-abschluss) auf 1789 bzw. 3840.
- Erlöse minus Aufwand im Zeitraum.

Womit Bank, Forderungen, Verbindlichkeiten und Umsatzsteuer beginnen, hängt von der Gewinnermittlung ab.

### EÜR-Jahre des Einzelunternehmens

Bank, Forderungen, Verbindlichkeiten und Umsatzsteuer beginnen ab Jahresbeginn ohne Vortrag aus dem Vorjahr.

- **Forderungen und Verbindlichkeiten** heißen nach ihrem Konto, etwa „Forderungen (1400)“ im SKR03 oder „Verbindlichkeiten (3300)“ im SKR04.

    Ist das laufende Jahr gewählt und weicht der Saldo von den [offenen Posten](auswertungen-offene-posten.md#offene-posten) ab, nennt die Kachel deren Betrag von heute, mit Link dorthin.
- **Umsatzsteuer:** Eine im neuen Jahr gezahlte Voranmeldung für das Vorjahr, etwa für Dezember (1780 bzw. 3820), mindert die Kachel, obwohl ihre Steuer im Vorjahr steht.

    Nicht mitgezählt sind Zahlungen auf 1790 und 1791 bzw. 3841 und 3845 und im Journal einer Kanzlei die Umbuchung „1789 an 1790“ bzw. „3840 an 3841“ zu Jahresbeginn.

### Bilanzierung

Bank, Forderungen, Verbindlichkeiten und Umsatzsteuer beginnen mit [Saldenvortrag](gmbh-abschluss-eroeffnung.md#saldenvortrag-und-eröffnung-gmbh-und-ug). Eine Zahlung für das Vorjahr tilgt die vorgetragene Umsatzsteuer. Forderungen und Verbindlichkeiten heißen „Offene Forderungen“ und „Offene Verbindlichkeiten“, wie die offenen Posten.

## Saldenliste

Sie zeigt jedes bebuchte Konto des Jahres, Quartals oder Monats mit Soll, Haben und Saldo. ‹ und › im Kopf blättern um den gewählten Zeitraum, auch über den Jahreswechsel, ebenso im Kontenblatt.

- **Gruppierung:** Die Konten stehen nach Kontenklasse, also nach der ersten Ziffer der Kontonummer. Im SKR03 sind das etwa 1 Finanz- und Privatkonten, 4 Betriebliche Aufwendungen und 8 Erlöskonten. Jede Klasse hat eine Zwischensumme und lässt sich einklappen.
- **Eröffnung:** der Saldo ab Jahresbeginn bis zum Beginn des gewählten Zeitraums, bei Bilanzierung dazu der Saldenvortrag aus den Vorjahren und die Eröffnungsbuchungen. Die Spalte erscheint nur, wenn es einen solchen Betrag gibt.
- **Generalumkehr:** Eine Gegenbuchung zieht den Betrag auf der ursprünglichen Seite ab.

    Fallen Buchung und Storno in denselben Monat, heben sich ihre Umsätze auf.

    Bei einem späteren Storno steht der Abzug im Stornomonat. So rechnen auch die Verkehrszahlen ab Jahresbeginn in der CSV.
- **Salden in Alltagssprache:** Erlöse und Aufwand stehen als positiver Betrag. Bei Bestandskonten wie Bank, Forderungen oder Steuern steht dazu „Guthaben“ oder „Schuld“. Die Buchhaltungsseite, S für Soll und H für Haben, steht klein daneben.
- **Summe:** Soll und Haben sind in der Summe immer gleich, sonst wäre eine Buchung nicht ausgeglichen.

## Kontenblatt

Es zeigt:

- Eröffnung, Bewegungen und Endsaldo als Kacheln.
- Den Saldoverlauf als Diagramm.
- Jede Buchung mit Datum, Text, Gegenkonten, Herkunft, Soll, Haben und laufendem Saldo.

Über ein Quartal oder Jahr kommt eine Zwischensumme je Monat dazu. Gegenkonten und Herkunft sind verlinkt, die Herkunft wie im [Journal](buchhaltung-buchungen.md#von-der-buchung-zum-vorgang).

Aus der [BWA](bwa-bilanz.md#bwa-für-bilanzierende-unternehmen) öffnet das Kontenblatt einen Zeitraum von–bis innerhalb eines Jahres. Die Eröffnung reicht dann bis zum Tag vor „von“, und blättern geht erst nach der Wahl eines anderen Zeitraums.

## Als CSV herunterladen

Saldenliste und Kontenblatt gibt es über „CSV“ als Datei, im selben Format wie die übrigen Exporte (Semikolon, Dezimalkomma, UTF-8 mit BOM). Das hilft etwa bei der Steuerberatung oder beim Abgleich mit Lexware Office.

### Dateinamen

Die Dateien heißen nach Zeitraum und Betrieb, etwa `Saldenliste-2026-Q1-Muster-GmbH.csv`, beim Kontenblatt mit dem Konto davor: `Kontenblatt-1200-2026-03-Muster-GmbH.csv`.

Der Zeitraum im Namen richtet sich nach dem Kalender, auch bei einem abweichenden Wirtschaftsjahr. Beginnt es im Oktober, heißt das erste Quartal des Wirtschaftsjahres 2025/26 `2025-Q4`.

### Summen- und Saldenliste

Die CSV der Saldenliste ist zugleich die **Summen- und Saldenliste**. Nach Konto, Bezeichnung, Kontenklasse, Eröffnung, Soll und Haben im Zeitraum, Saldo und S/H folgen:

- der EB-Wert (Saldenvortrag und Eröffnungsbuchungen, nur bei Bilanzierung),
- die Verkehrszahlen ab Jahresbeginn bis zum Ende des Zeitraums (Soll kumuliert, Haben kumuliert), ohne den EB-Wert.

Dasselbe Journal steht im [Jahresexport](exporte-jahresarchiv.md#jahresexport) als `buchungen/journal.csv`, eine Zeile je Buchungszeile, mit Buchungs-ID, Quelle, Kontenrahmen, KOST1, KOST2 und Verweis auf die Ursprungsbuchung bei Gegenbuchungen.
