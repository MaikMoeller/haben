---
title: "Buchungssätze: Rechnung, Storno, Zahlung"
description: >-
  Was Haben in SKR03 und SKR04 bucht, wenn du eine Rechnung festschreibst, stornierst oder bezahlt bekommst,
  dazu Anlagen und Pauschalen.
---

# Buchungssätze

Die Tabellen zeigen je Vorgang die Zeilen einer Buchung. Kontenrahmen, Ist- und Soll-Versteuerung und Steuerschlüssel erklären eigene Seiten: [Kontenrahmen](buchhaltung-kontenrahmen.md), [Versteuerung](buchhaltung-versteuerung.md), [Steuerschlüssel](buchhaltung-steuerschluessel.md).

- Bei mehreren Steuersätzen entstehen Erlös-, Aufwands- und Steuerzeilen je Satz; Zeilen mit 0 € entfallen.
- Negative Beträge (Storno, Korrektur, Gutschrift, Rückzahlung) drehen Soll und Haben.

Weitere Vorgänge: [Belege](buchhaltung-buchungssaetze-belege.md), [Bankumsätze ohne Rechnung oder Beleg](buchhaltung-buchungssaetze-bank.md), [Lohnabrechnung](buchhaltung-buchungssaetze-lohn.md), [Umzug aus Lexware Office](buchhaltung-buchungssaetze-umzug.md).

## Rechnung festschreiben

Beschreibung: `Rechnung <Nummer> · <Kunde>`.

- **Soll-Versteuerung:** gebucht auf den [Leistungstag](umsatzsteuer-kennzahlen.md#leistungstag-bei-soll-versteuerung).
- **Ist-Versteuerung:** gebucht auf das Rechnungsdatum.
- **Schlussrechnung im Bilanzverfahren** von GmbH und UG: auch bei Ist am Leistungstag.

Weitere Ausnahmen stehen unter [Leistungstag bei Soll-Versteuerung](umsatzsteuer-kennzahlen.md#leistungstag-bei-soll-versteuerung).

| Konto SKR03 | Konto SKR04 | Soll | Haben |
| --- | --- | --- | --- |
| 1400 Forderungen | 1200 Forderungen | brutto | |
| 8400 / 8300 / 8290 Erlöse | 4400 / 4300 / 4290 Erlöse | | netto je Satz |
| Soll: 1776 / 1771 Umsatzsteuer | Soll: 3806 / 3801 Umsatzsteuer | | Steuer je Satz |
| Ist: 1766 / 1761 USt nicht fällig | Ist: 3816 / 3811 USt nicht fällig | | Steuer je Satz |
| 1732 Erhaltene Kautionen | 3550 Erhaltene Kautionen | | [Kaution](rechnungen-positionen.md#kaution) |

### Rechnungen ohne Steuerausweis

[Rechnungen ohne Steuerausweis](rechnungen-umsatzsteuer.md#rechnungen-ohne-steuerausweis) haben keine Steuerzeile und gehen auf ein eigenes Erlöskonto, bei Ist- wie bei Soll-Versteuerung. Beispiel Reverse Charge über 1.000,00 €:

| Konto SKR03 | Konto SKR04 | Soll | Haben |
| --- | --- | --- | --- |
| 1400 Forderungen | 1200 Forderungen | 1.000,00 | |
| 8336 Erlöse Reverse Charge | 4336 Erlöse Reverse Charge | | 1.000,00 |

| Fall | SKR03 | SKR04 |
| --- | --- | --- |
| Leistungen ins Drittland | 8338 | 4338 |
| Steuerfreie Umsätze nach § 4 UStG | 8100 | 4100 |
| Kleinunternehmer-Rechnungen | 8192 | 4184 |
| Kleinunternehmer, Buchungsjahre bis 2024 | 8195 | 4185 |

Zu den früheren Konten siehe [Neue Ausgabe des Kontenrahmens](buchhaltung-kontenrahmen.md#neue-ausgabe-des-kontenrahmens).

### Verkauf einer Anlage

Beim [Verkauf einer Anlage](anlagen-abgang.md#verkauf) gehen 19 %, Ausfuhr, innergemeinschaftliche Lieferung und Kleinunternehmer auf 8820, 8827, 8828 bzw. 8829 (SKR04 4845, 4844, 4848, 4849). Sonst gilt dasselbe Erlöskonto wie ohne das Feld.

## Stornorechnung und Rechnungskorrektur

- **Stornorechnung:** eine neue Rechnung mit allen Positionen der ursprünglichen, negativ, und sofort festgeschrieben.
- **Rechnungskorrektur:** entsteht als Entwurf mit negativen Positionen, die angepasst werden (eine aus dem Fremdsystem gleich festgeschrieben); sie muss den Betrag mindern.

Beide bekommen eine eigene Nummer, verweisen auf die ursprüngliche Rechnung und übernehmen deren Umsatzsteuer-Behandlung. Gebucht werden sie wie oben, mit gedrehten Seiten. Zwei Fälle kommen auch ohne Verweis vor:

- eine aus dem [Umzug](buchhaltung-buchungssaetze-umzug.md) übernommene Gutschrift an einen Kunden,
- eine aus dem Fremdsystem zu einer Rechnung vor dem Start, mit der Steuerbehandlung aus ihrer E-Rechnung.

| Konto SKR03 | Konto SKR04 | Soll | Haben |
| --- | --- | --- | --- |
| 8400 / 8300 / 8290 Erlöse | 4400 / 4300 / 4290 Erlöse | netto je Satz | |
| 1776 / 1771 bzw. 1766 / 1761 | 3806 / 3801 bzw. 3816 / 3811 | Steuer je Satz | |
| 1732 Erhaltene Kautionen | 3550 Erhaltene Kautionen | [Kaution](rechnungen-positionen.md#kaution), nur beim Storno | |
| 1400 Forderungen | 1200 Forderungen | | brutto |

Buchungsdatum ist das Datum der Storno- bzw. Korrekturrechnung.

### Schon bezahlt

War die ursprüngliche Rechnung schon bezahlt, bleibt die Stornorechnung mit dem gezahlten Betrag offen. Die Rückzahlung wird ihr im Bankabgleich zugeordnet und wie ein Zahlungseingang mit negativem Betrag gebucht: Forderungen an Bank, bei Ist-Versteuerung zusätzlich Umsatzsteuer an „Umsatzsteuer nicht fällig“.

### Aus dem Fremdsystem zu einer Rechnung vor dem Start

Die Rechnung ist in den alten Büchern bezahlt. Deshalb bucht Haben die Steuer wie bei Ist-Versteuerung auf „Umsatzsteuer nicht fällig“, auch bei Soll.

Die Rückzahlung im Bankabgleich bucht sie auf „Umsatzsteuer“ um ([Storno oder Korrektur zu einer Rechnung vor dem Start](rechnungen-fremdsystem-storno.md#storno-oder-korrektur-zu-einer-rechnung-vor-dem-start)).

<a id="aus-lexoffice-übernommen"></a>

### Aus Lexware Office übernommen

Storno und Korrektur gehen gegen den Saldenvortrag statt gegen die Erlöse, auch das Storno einer Korrektur dazu, siehe [Eröffnungsbuchungen](buchhaltung-buchungssaetze-umzug.md).

Bei Soll-Versteuerung meldet die Voranmeldung die Korrektur im Monat der Korrektur mit Bemessungsgrundlage und Steuer (§ 17 UStG). Die Zeile gegen den Saldenvortrag trägt dafür je Steuersatz den Steuerschlüssel.

## Zahlungseingang auf eine Rechnung

Beim Zuordnen eines Bankumsatzes zu einer Rechnung im [Bankabgleich](bank.md), gebucht auf den Buchungstag des Umsatzes. Beschreibung: `Zahlung <Nummer> · <Gegenpartei>`.

| Konto SKR03 | Konto SKR04 | Soll | Haben |
| --- | --- | --- | --- |
| 1200 Bank | 1800 Bank | Zahlbetrag | |
| 1400 Forderungen | 1200 Forderungen | | Zahlbetrag |

Bei Ist-Versteuerung kommt die Umbuchung des Steueranteils dazu:

| Konto SKR03 | Konto SKR04 | Soll | Haben |
| --- | --- | --- | --- |
| 1766 / 1761 USt nicht fällig | 3816 / 3811 USt nicht fällig | Steueranteil je Satz | |
| 1776 / 1771 Umsatzsteuer | 3806 / 3801 Umsatzsteuer | | Steueranteil je Satz |

Der Steueranteil ist Zahlbetrag mal Steuer durch Bruttobetrag der Rechnung, je Satz gerundet. Ein Steuer-Rundungsrest geht auf den steuerpflichtigen Satz mit dem größten Steuerbetrag (nie auf einen 0-%-Posten). Bezahlt ein Kunde in Raten, wird jede Rate so gebucht.

## Zuordnung aufheben

Eine Zuordnung wird nicht gelöscht. Haben legt eine Gegenzeile mit negativem Betrag an (`allocations.reverses_id`) und bucht eine Gegenbuchung: alle Zeilen der ursprünglichen Buchung, Soll und Haben vertauscht.

Sie verweist über `reverses_id` auf die ursprüngliche Buchung, trägt die Beschreibung `Storno: …` und das Datum der Aufhebung. Danach ist der Umsatz wieder offen und kann neu zugeordnet werden.

Im Kontenblatt stehen Gegenbuchungen auf den gebuchten Seiten. Die [Saldenliste](buchhaltung-konten.md#saldenliste) rechnet sie als Generalumkehr. Im DATEV-Buchungsstapel trägt jede Zeile der Gegenbuchung eine „1“ im [Feld 118 „Generalumkehr (GU)“](https://developer.datev.de/de/file-formats/details/datev-format/format-description/booking-batch).

## Anlagen und AfA

- **Kauf:** Ein Beleg mit der Kategorie „Anlagegut“ bucht den Nettobetrag auf das Anlagekonto statt in den Aufwand (ohne Vorsteuerabzug Netto und Steuer).
- **Jahresende:** **AfA … buchen** bucht je Anlage AfA-Konto an Anlagekonto.
- **Abgang:** **AfA … buchen** bucht zusätzlich den Restbuchwert (2310 bzw. 6895, bei einer Entnahme mit Buchgewinn 2315 bzw. 4855) an Anlagekonto.
    Bei einer Entnahme dazu Privatentnahmen an „Erlöse aus Verkäufen Sachanlagevermögen“.
- **Übernommene Anlagen** bekommen mit der ersten AfA ihre Eröffnung Anlagekonto an 9000.

Konten stehen unter [Art und Abschreibung](anlagen-abschreibung.md#arten-und-vorschläge), Beispiele unter [AfA buchen](anlagen-buchen.md) und [Abgang](anlagen-abgang.md).

## Pauschalen ohne Beleg

Diese Pauschalen bucht Haben beim Eintragen als Aufwand an Privateinlage (1890 bzw. 2180):

| Pauschale | SKR03 | SKR04 |
| --- | --- | --- |
| Homeoffice-Tagespauschale | 4287 | 6347 |
| Arbeitszimmer-Jahrespauschale (Buchung zum 31.12.) | 4288 | 6348 |
| Fahrten mit dem Privatfahrzeug | 4673 | 6673 |
| Verpflegungsmehraufwand | 4674 | 6674 |
| Wege zwischen Wohnung und Betriebsstätte (Entfernungspauschale) | 4678 | 6688 |

Homeoffice-Pauschalen für Buchungsjahre bis 2024 stehen auf 4288 bzw. 6348. Welche später gebuchten dort stehen und trotzdem als Tagespauschale zählen, steht unter [Neue Ausgabe des Kontenrahmens](buchhaltung-kontenrahmen.md#homeoffice-pauschalen-auf-4288-bzw-6348).

Ein Storno ist eine Gegenbuchung am selben Tag auf die Konten der ursprünglichen Buchung. Sätze und Grenzen stehen unter [Pauschalen](pauschalen.md).
