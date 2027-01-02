---
title: "CSV-Import für Kontakte, Artikel, Anlagen und Fahrten"
description: >-
  Kontakte, Artikel, Anlagen und Fahrten aus einer CSV-Datei übernehmen, etwa aus Lexware Office oder
  Excel – mit Spaltenzuordnung und Vorschau.
---

# CSV-Import

Kontakte, Artikel, Anlagen und Fahrten übernimmst du aus einer CSV-Datei, etwa aus einem Export von Lexware Office, einer anderen Buchhaltung, einer Fahrtenbuch-App oder einer Excel-Liste.

Den Import öffnest du unter **Einstellungen › Import**: Wähle unter **Was importieren?** Kontakte, Artikel, Anlagen oder Fahrten und klicke **CSV importieren**; die Reiter oben auf der Seite wechseln zwischen den Arten.

Auf den Seiten **Kontakte**, **Artikel**, **Anlagen** und **Fahrtenbuch** öffnet **⋯ › CSV importieren** im Seitenkopf direkt den Import der jeweiligen Art.

Rechnungen, Belege und Buchungen gehen nicht per CSV, sondern über den [Umzug nach Haben](umzug.md); Kontoauszüge kommen über den [Bankimport](bank.md).

## So gehst du vor

1. **Datei wählen.** Bis 5 MB und 5.000 Zeilen; die erste nicht leere Zeile enthält die Spaltennamen. Trennzeichen und Kodierung erkennt Haben selbst, du kannst sie aber festlegen.
2. **Vorschau.** Haben ordnet die Spalten nach ihren Namen den Feldern zu und prüft jede Zeile. Änderst du danach Trennzeichen, Kodierung oder den ersten Tag in Haben, verschwindet die Vorschau; übernommen wird nur, was eine Vorschau gezeigt hat.
3. **Spalten zuordnen.** Passt eine Zuordnung nicht, wählst du je Feld die richtige Spalte oder „nicht übernehmen“. Die Vorschau rechnet nach jeder Änderung neu.
4. **Übernehmen.** Der Knopf nennt, wie viele Datensätze neu angelegt werden, bei [Kontakten aus DATEV](csv-import-datev.md#kontakte-aus-datev) samt den bestätigten Vorschlägen. Danach steht da, wie viele übernommen und wie viele übersprungen wurden.

## Datei

| Einstellung | Was Haben macht |
| --- | --- |
| Trennzeichen | Semikolon, Komma oder Tabulator, erkannt an den ersten Zeilen. Felder in Anführungszeichen dürfen das Trennzeichen und Zeilenumbrüche enthalten. Eine Zeile mit mehr Werten als Spalten übernimmt Haben nicht: Dort steht ein Trennzeichen ohne Anführungszeichen in einem Feld. |
| Kodierung | UTF-8 mit oder ohne BOM, UTF-16 mit BOM und Windows-1252 („CSV (Trennzeichen-getrennt)“ aus Excel unter Windows). Wählst du UTF-8 und die Datei ist es nicht, lehnt Haben sie ab, statt Umlaute zu zerstören. |
| Zeilennummer | Die Vorschau zählt Datensätze wie die Datei, die Kopfzeile ist Zeile 1. Leere Zeilen fallen weg. |

### Werte

| Art | Format |
| --- | --- |
| Beträge | Deutsch, `1.234,56`, auch `12,5`, `100 €` oder `EUR 100`, ein Minus vorn. `1.234` ist mehrdeutig und wird abgelehnt: schreibe `1.234,00` oder `1234`. Englische Tausendertrenner wie `1,234.56` lehnt Haben ab. Gerechnet wird in ganzen Cent. |
| Datum | `TT.MM.JJJJ` oder `JJJJ-MM-TT`. Zweistellige Jahre nimmt Haben nur bei Fahrten an, als 20xx; eine Anschaffung von `99` könnte 1999 oder 2099 sein. |
| Steuersatz | `19`, `19 %`, `19,00`, `7`, `0`, auch `USt 19%` wie in der Artikelvorlage von Lexware Office. Andere Sätze (16 %, 5 %) kennt der Artikelkatalog nicht. |
| Land | Ländercode nach ISO 3166-1 (`DE`), die Ziffern daraus wie in Lexware Office (`276`) oder der deutsche Name (`Deutschland`, `Österreich`, `Schweiz` …). Leer ist Deutschland. |

### Formeln (CSV-Injection)

Ein Text, der mit `=` oder `@` beginnt, oder mit `+` oder `-` und danach nicht nur Ziffern, sähe in Excel oder LibreOffice wie eine Formel aus. Öffnet jemand später einen Export aus Haben, könnte die Tabellenkalkulation sie ausführen.

Haben übernimmt solche Zeilen nicht und nennt das Feld; entferne das Zeichen am Anfang in der Datei. Negative Zahlen sind kein Problem, Telefonnummern wie `+49-171-…` auch nicht: Beim Telefon gelten nur die [erlaubten Zeichen](csv-import-kontakte.md#kontakte). Die Exporte von Haben setzen vor Texte mit so einem Zeichen am Anfang zusätzlich ein `'`.

## Dubletten und Fehler

Haben legt nichts doppelt an. Bei Artikeln kannst du zusätzlich wählen, ob vorhandene Artikel aktualisiert werden sollen:

- **Dublette:** Gibt es den Datensatz schon in Haben (auch archiviert) oder steht er weiter oben in derselben Datei, überspringt Haben die Zeile. Die Vorschau nennt das Merkmal, etwa „Gibt es schon (Kundennummer 10001)“ oder „Wie Zeile 3 (E-Mail …)“.
- **Trotzdem anlegen:** Teilt ein Kontakt nur die E-Mail-Adresse mit einem anderen, etwa zwei Firmen derselben Person, wählst du ihn in der Vorschau mit **Trotzdem anlegen**, einzeln oder alle auf einmal.

    Stimmt noch etwas überein, auch mit einer neuen Zeile weiter unten, nennt die Vorschau dieses Merkmal, und die Zeile bleibt übersprungen.
- **Fehler:** Zeilen mit Fehlern übernimmt Haben nicht; die Vorschau nennt jeden Fehler mit dem Feld. Korrigiere die Datei und lade sie noch einmal: Was schon übernommen ist, zählt dann als Dublette.
- **Alles oder nichts:** Alle neuen Zeilen entstehen in einer Transaktion. Scheitert eine beim Speichern, wird keine angelegt.
- Die Vorschau zeigt je Ergebnis bis zu 200 Zeilen, Fehler und Dubletten zuerst, dann neue Zeilen mit einem Hinweis; Vorschläge aus [DATEV-Stammdaten](csv-import-datev.md#kontakte-aus-datev) und Kontakte, die du trotzdem anlegen kannst, stehen immer alle darin.
- Jede angelegte Zeile steht wie beim Anlegen von Hand im Änderungsprotokoll.

| Art | Wiedererkannt an |
| --- | --- |
| Kontakte | Kundennummer, Lieferantennummer, Debitor, Kreditor, jeder E-Mail-Adresse, USt-IdNr. oder Name (Groß- und Kleinschreibung egal) |
| Kontakte aus DATEV | Debitor oder Kreditor; am Namen nur als Vorschlag ([Kontakte aus DATEV](csv-import-datev.md#kontakte-aus-datev)) |
| Artikel | Artikelnummer; eine Zeile ohne Nummer an der Bezeichnung, auch gegen einen Artikel mit Nummer |
| Anlagen | Bezeichnung, Anschaffungsdatum und Anschaffungskosten zusammen |
| Fahrten | Kennzeichen, Tagen, Kilometerständen und Art zusammen |

Eine Debitor- oder Kreditornummer, die schon ein Kontakt trägt (auch ein archivierter) oder die weiter oben in der Datei steht, zeigt die Vorschau so als Dublette mit der Nummer; Haben überschreibt und vergibt sie nicht ein zweites Mal.

Die Spalten „Debitorennummer“ und „Kreditorennummer“ ordnet Haben dem DATEV-Debitor bzw. -Kreditor zu; meint deine Datei damit Kunden- bzw. Lieferantennummer, ordnest du sie in der Vorschau dorthin um.

Bei Kontakten zählt auch der Name, wie beim [Abruf im Umzug](umzug-abruf.md#schritt-2-abruf): Lieber einmal zu viel überspringen als einen Kunden doppelt anlegen. Einen zweiten Kunden mit gleichem Namen legst du von Hand an.

## Wobei brauchst du Hilfe?

<div class="grid cards" markdown>

- :material-domain: **[Kontakte](csv-import-kontakte.md)**

    Felder und Spaltennamen.

- :material-book-edit-outline: **[Kontakte aus DATEV](csv-import-datev.md)**

    Debitoren und Kreditoren.

- :material-receipt-text-outline: **[Artikel](csv-import-artikel.md)**

    Neu anlegen oder aktualisieren.

- :material-chart-box-outline: **[Anlagen](csv-import-anlagen.md)**

    Übernahme ohne Buchung.

- :material-map-outline: **[Fahrten](csv-import-fahrten.md)**

    Aus einer App ins Fahrtenbuch.

</div>

## Beispiele

Kontakte, wie Excel unter Windows sie speichert (Windows-1252, Semikolon):

```
Kundennummer;Firmenname;Vorname;Nachname;Straße;PLZ;Ort;Land;E-Mail;USt-IdNr.;IBAN
10001;Müller & Söhne GmbH;;;Hauptstraße 5;50667;Köln;DE;rechnung@mueller.example;DE136695976;DE89 3704 0044 0532 0130 00
10002;;Erika;Mustermann;Lindenweg 2;80331;München;Deutschland;erika@mustermann.example;;
```

Artikel (UTF-8, Komma):

```
Artikelnummer,Bezeichnung,Einheit,Nettopreis,Umsatzsteuer
B-01,Beratung,Stunde,"110,00",19
F-01,Fachbuch,Stück,"39,90",7
```

Anlagen zum ersten Tag in Haben 01.01.2026:

```
Bezeichnung;Art;Anschaffungsdatum;Anschaffungskosten;Nutzungsdauer;Restbuchwert
VW Passat;Fahrzeug;15.03.2024;36.000,00;6;25.000,00
Schreibtisch;Büromöbel;01.07.2023;1.300,00;13;1.050,00
```

Fahrten:

```
Kennzeichen;Beginn;Ende;km von;km bis;Art;Ziel;Zweck;Partner
XX-HB 123;05.01.2026;05.01.2026;48200;48254;Geschäftlich;Musterstadt, Hauptstraße 1;Workshop;Muster GmbH
XX-HB 123;05.01.2026;06.01.2026;48254;48290;Privat;;;
```

[Zurück zur Übersicht](ueberblick.md)
