---
title: "Umzug aus BuchhaltungsButler mit PDF-Belegen"
description: >-
  Buchungen, Belege und PDFs aus BuchhaltungsButler in Haben archivieren: Exporte, Testlauf,
  Zuordnung, Grenzen und Abgleich je Geschäftsjahr.
---

# Umzug aus BuchhaltungsButler

Der Umzug aus BuchhaltungsButler läuft über **Einstellungen › Import › BuchhaltungsButler**. Haben liest die Exportdateien direkt ein – ein API-Zugang ist nicht nötig. Der Altbestand wird unveränderlich archiviert und nicht als neue, zu prüfende Belege in die laufende Buchhaltung gestellt. Was für jeden Umzug gilt (Stichtag, Exporte, Abgleich je Jahr, Checkliste vor der Kündigung), steht unter [Umzug nach Haben](umzug.md).

## Exporte

Je Geschäftsjahr brauchst du:

- den **BB Standardexport** als `BB_Buchungsstapel.csv`,
- den **DATEV-Buchungsstapel** als `EXTF_Buchungsstapel.csv`,
- die **Belegdateien** als `Belege.zip`.

Diese drei Dateien kannst du getrennt auswählen. Alternativ verwendest du `datenexport.zip`, das den BB Standardexport und `Belege.zip` enthält, zusammen mit dem separaten EXTF-Buchungsstapel. Liegt der EXTF-Buchungsstapel ebenfalls in einer .zip, legt Haben ihn beim Import zusätzlich als eigene DATEV-Datei unter **Originaldateien** ab; die hochgeladene .zip bleibt unverändert erhalten.

In BuchhaltungsButler findest du den Export unter **Abschluss › Buchungssätze und Belege exportieren**. Wähle den Zeitraum und aktiviere **Belege anhängen**. Der [BuchhaltungsButler-Hilfeartikel zum Export](https://wissen.buchhaltungsbutler.de/hc/de/articles/11445407988637-Buchungss%C3%A4tze-und-Belegbilder-in-unterschiedlichen-Formaten-exportieren) beschreibt die Formate.

## Testlauf und Import

1. Wähle die Exportdateien aus.
2. Starte den **Testlauf**. Er schreibt nichts in die Datenbank.
3. Prüfe Jahr, Anzahl der Buchungen, Belege und PDFs sowie etwaige Hinweise.
4. Bestätige anschließend **Diese Daten importieren**.

Der Testlauf bricht ab, wenn beispielsweise:

- Buchungsnummern fehlen oder doppelt sind,
- BB- und DATEV-Export bei Betrag, Datum, Konten oder Steuerschlüssel abweichen,
- ein PDF fehlt, kein PDF-Signaturheader hat oder zu keiner Buchung mit Beleg-URL gehört,
- die Kontenrichtung einer Buchung nicht eindeutig ist.

Erst ein fehlerfreier Testlauf lässt den Import zu.

## Was Haben übernimmt

- alle Zeilen des DATEV-Buchungsstapels,
- je Buchung mit Beleg-URL einen historischen Archivbeleg,
- Rechnungsnummer, Rechnungsdatum, Gegenpartei, Betrag und Steuersatz,
- die zugehörigen Original-PDFs, auch mehrere Dateien einer Buchung,
- die unveränderten Originalexporte mit ihren SHA-256-Prüfsummen.

Die PDFs ordnet Haben über die Dateinamen im Export den Buchungen zu; fehlt eine genannte Datei, bricht der Testlauf mit ihrem Namen ab. Eine Datei kann an mehreren Buchungen hängen. Buchungen ohne Beleg stehen nur im DATEV-Buchungsstapel.

## Abgleich je Jahr

Für Jahre aus BuchhaltungsButler rechnet der Abgleich Einnahmen, Ausgaben und Umsatzsteuer aus dem DATEV-Buchungsstapel desselben Exports, wie bei einem Umzug nur über DATEV. Die Archivbelege zählen dort nur als vorhandene Belege und Dateien: Ob eine Buchung Einnahme, Ausgabe oder weder noch ist, ließe sich aus den Konten allein nur schätzen, etwa bei Anlagenverkäufen, Bestandskonten, Ertragsteuern oder Erstattungen. Aus demselben Grund gibt es für diese Jahre keine Umsatzsteuer je Monat und keine Aufstellung von Privatem und Geldtransit; die Belege erscheinen auch nicht in der Zeitraumabfrage für die Umsatzsteuer.

Bist du unter dem Jahr etwa von Lexware Office zu BuchhaltungsButler gewechselt, zählt der Abgleich für dieses Jahr beides; die Umsatzsteuer je Monat zeigt dann nur die Monate aus dem ersten Programm. Die letzte Rechnungsnummer eines Jahres nennt der Abgleich auch aus den BuchhaltungsButler-Belegen.

Die Summen aus dem Buchungsstapel sind eine [Näherung nach Kontenklassen](umzug.md#schritt-5-abgleich-je-jahr). Weitere Erträge und Aufwendungen außerhalb dieser Klassen, etwa Zinsen oder Kfz-Steuer (SKR03 Klasse 2, SKR04 Klasse 7), zählen dort nicht mit.

**Kontenrahmen, Rechtsform und Versteuerungsart kommen aus den Firmendaten in Haben.** Vorhandene Kontakte werden nur verknüpft, wenn der Name genau und ohne Mehrdeutigkeit übereinstimmt; neue Kontaktdatensätze entstehen aus den Belegdaten nicht.

Ein erneuter Import überspringt bereits vorhandene Belege und Originalexporte. Einen sich mit einem anderen DATEV-Stapel überschneidenden Zeitraum kannst du nicht doppelt einlesen.

## Grenzen

- **Keine aktiven Neubuchungen:** Die Altbelege erzeugen keine neuen Buchungen, Zahlungen, offenen Posten oder ELSTER-Meldungen.
- **Keine Zahlungshistorie:** Der Export liefert keine verlässlichen Einzelzahlungen. Der Status lautet deshalb „archiviert“; bezahlte oder offene Beträge werden nicht geschätzt.
- **Keine Rechnungspositionen:** Die Exporte enthalten Kopfdaten und Kontierungen, aber keine vollständigen Positionen wie Artikel, Menge und Einzelpreis.
- **Keine vollständigen Kontakte:** Den Stamm „Debitoren/Kreditoren“ (`EXTF_DebKred_Stamm_….csv`) übernimmst du bei Bedarf über den [CSV-Import der Kontakte](csv-import.md#kontakte-aus-datev).
- **Keine Umsatzsteuer je Monat:** Die Summen des DATEV-Buchungsstapels gelten für das ganze Jahr, und ohne Einzelzahlungen lässt sich bei Ist-Versteuerung die Zahlungsperiode nicht rekonstruieren. Vergleiche historische Steuerwerte mit den Originalauswertungen und den ELSTER-Protokollen.

Ergänze je Geschäftsjahr noch den Datenexport für die Betriebsprüfung, ELSTER-Protokolle und Kontoauszüge unter [Exporte ablegen](umzug.md#schritt-4-exporte-ablegen) und vergleiche im Abgleich je Jahr Buchungen, Dateien und Summen mit BuchhaltungsButler.

## Dateigröße

Der BB-Import nimmt einzelne Exportdateien bis 500 MB an, andere Archivdateien bis 100 MB.
