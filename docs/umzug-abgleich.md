---
title: "Abgleich je Jahr: Ist beim Umzug alles da?"
description: >-
  Schritt 5 beim Umzug: Prüfungen und Summen je Geschäftsjahr, Umsatzsteuer je Monat vergleichen und die
  Rechnungsnummern weiterzählen.
---

# Abgleich je Jahr

## Schritt 5: Abgleich je Jahr

Für jedes Geschäftsjahr, aus dem Belege, Buchungen oder Dateien vorliegen, zeigt Haben eine Karte mit Prüfungen. Ein Jahr ist „vollständig“, wenn alle erfüllt sind:

| Prüfung | Erfüllt, wenn |
| --- | --- |
| Belege und Rechnungen per API abgerufen | mindestens ein Beleg mit Datum in diesem Jahr vorliegt |
| Jeder Beleg hat eine Datei | kein Beleg des Jahres ohne Datei ist; bestätigte und Buchungen ohne Beleg zählen getrennt ([Dateistand](umzug-abruf.md#dateistand)). **Belege mit fehlender Datei ansehen** zeigt die Liste |
| DATEV-Buchungsstapel übernommen | Buchungen mit Datum in diesem Jahr eingelesen sind |
| Jede Buchung mit Belegnummer findet ihren Beleg | jede Buchung mit Belegfeld 1 einen Beleg mit derselben Nummer (Leerzeichen, führende Nullen und Groß-/Kleinschreibung egal) oder über den Beleglink findet; Buchungen ohne Belegnummer, etwa Umbuchungen, zählt Haben nur |
| Kein übernommener Posten schon vor dem Stichtag bezahlt | nur bei sevDesk und nur sichtbar, wenn nicht erfüllt: Nach einem späteren Abruf war ein übernommener Posten schon bis zum Stichtag ganz oder teilweise ausgeglichen. In Haben ändert sich nichts; prüfe ihn. Bei einer Rechnung verschwindet der Punkt mit ihrer Stornorechnung, bei einem Beleg bleibt er stehen |
| IDEA-Export archiviert | eine Datei der Art IDEA mit diesem Jahr vorliegt |
| ELSTER-Protokolle archiviert | mindestens ein ELSTER-Protokoll mit diesem Jahr vorliegt |
| Kontoauszüge archiviert | mindestens ein Kontoauszug mit diesem Jahr vorliegt |

Daneben stehen Einnahmen netto, Umsatzsteuer, Ausgaben netto und Vorsteuer nach Belegdatum und die letzte Rechnungsnummer des Jahres. Vergleiche die Summen mit den Auswertungen im alten Programm.

Was weder Einnahme noch Ausgabe ist (Privates, Geldtransit, Darlehen, aus sevDesk und Papierkram die Umsatzsteuer an das Finanzamt, bei GmbH und UG Gesellschafter, Kapital und Steuern vom Einkommen), fehlt in diesen Summen und steht in einer eigenen Tabelle **Weder Einnahme noch Ausgabe**.

Weicht eine Summe ab, steckt der Unterschied oft hier.

Stehen danach unter **Fristen** Voranmeldungen oder Erklärungen, die schon ohne Haben abgegeben sind, führt **Beginn der Fristen festlegen** zur [Einstellung dafür](fristen.md#beginn-nach-einem-umzug).

Gibt es für ein Jahr keine Belege, rechnet Haben die Summen näherungsweise aus dem DATEV-Stapel: Erlöse und Aufwand nach Kontenklassen (SKR03 8 sowie 3 und 4, SKR04 4 sowie 5 und 6), die Steuer wie im [Abschluss aus dem Stapel](umzug-gmbh.md#abschluss-aus-dem-datev-stapel-gmbh-und-ug) oder aus den Steuerkonten.

Bei § 13b und beim innergemeinschaftlichen Erwerb zählt nur der Nettobetrag; Umbuchungen zwischen Steuerkonten zählen nicht.

### Umsatzsteuer je Monat

Hat ein Jahr Belege, klappt in seiner Karte **Umsatzsteuer je Monat** die Kennzahlen je Monat auf, gerechnet aus diesen Belegen. Wie die Steuerarten des alten Programms auf die Kennzahlen kommen, steht auf seiner Seite.

| Spalte | Inhalt |
| --- | --- |
| Kz 81, Kz 86 | Bemessungsgrundlage der Umsätze zu 19 bzw. 7 % |
| Kz 66 | Vorsteuer aus Ausgabebelegen nach Belegdatum |
| Kz 21, 41, 43, 45, 60 … | Sonderfälle nach der Steuerart der Rechnung; erscheinen nur, wenn im Jahr etwas drinsteht |
| Kz 46, 47, 84, 85, 67, 89, 93, 61 | Bezüge, für die du die Steuer selbst schuldest (§ 13b, innergemeinschaftlicher Erwerb), nach Belegdatum; erscheinen nur, wenn im Jahr etwas drinsteht |
| Kz 62 | Entstandene Einfuhrumsatzsteuer nach Belegdatum, nur aus [Lexware Office](lexoffice-abgleich.md#einfuhrumsatzsteuer); erscheint nur, wenn im Jahr etwas drinsteht |
| Steuerfrei | Kz 48 nach § 4 Nr. 8–29 UStG, als Kleinunternehmer ab 2025 ebenfalls Kz 48 ([Umsätze ohne Steuer](umsatzsteuer-ohne-steuer.md#umsätze-ohne-steuer-kz-21-41-43-45-48-und-60)) |
| OSS | Fernverkäufe und elektronische Dienstleistungen über das OSS-Verfahren; gehören nicht in die Voranmeldung |
| Andere Sätze | 0 %, Altsätze und unbekannte Steuerarten, nur zur Information |
| Andere Bezüge | Ausgaben mit eigener Steuerart (sevDesk), § 13b oder innergemeinschaftlichem Erwerb (Lexware Office), deren Kennzahlen Haben nicht kennt oder nicht abgerufen hat; netto, nur zur Information |

Bei Soll-Versteuerung zählen Einnahmen nach Belegdatum, [Abschlagsrechnungen aus Lexware Office](lexoffice-abgleich.md#abschlagsrechnungen) nach den Zahlungen. Bei Ist-Versteuerung zählen sie im Monat der einzelnen Zahlungen; eine Teilzahlung lässt den Rest offen, Skonto, Mahnkosten, Forderungsausfälle und die Verrechnung mit einer Gutschrift zählen nicht, eine Zahlung an einer stornierten Rechnung ebenfalls nicht.

Rechnungen aus Lexware Office, die mit einer Gutschrift verrechnet sind, bei Ist-Versteuerung:

- **Gutschrift zu dieser Rechnung:** Zahlungen verteilen sich auf die Steuersätze, die nach der Gutschrift übrig bleiben. Was davor bezahlt war, berichtigt der Abgleich im Monat der Verrechnung. War da schon mehr bezahlt, als übrig bleibt, gelten weiter die Steuersätze der Rechnung.
- **Gutschrift ohne Bezug zur Rechnung:** Von der Verrechnung zählt keine der beiden Seiten. Bei verschiedenen Steuersätzen weicht der Abgleich ab.

Kz 21, 41, 45 und 60 zählen auch bei Ist-Versteuerung im Monat der Rechnung. Gutschriften mindern die Umsätze.

Lege die übermittelten Voranmeldungen (ELSTER-Protokolle) daneben und vergleiche Monat für Monat. ELSTER meldet Bemessungsgrundlagen in vollen Euro, kleine Abweichungen sind normal. Größere entstehen durch nachträgliche Korrekturen, von Hand angepasste Voranmeldungen oder Stornos im alten Programm; kläre sie vor der Kündigung.

### Rechnungsnummern weiterzählen

Im laufenden Jahr erinnert die Karte daran, die nächste Rechnungsnummer in den [Einstellungen](einrichtung-nummern.md#rechnungsnummern) auf die Nummer nach der letzten aus dem alten Programm zu setzen, damit der Nummernkreis lückenlos weiterläuft.
