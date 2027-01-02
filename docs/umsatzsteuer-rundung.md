---
title: "Rundung, Kz 83 und übernommene Buchungen"
description: >-
  Welche Kennzahlen volle Euro oder Cent tragen, wie Kz 83 entsteht, Quellen aufklappen sowie Posten aus Lexware Office
  und Umbuchungen im Abschluss.
---

# Rundung, Kz 83 und Übernahmen

## Rundung und Kz 83

ELSTER erwartet die Bemessungsgrundlagen in vollen Euro. Haben schneidet die Cent ab, für ein Quartal einmal für das ganze Quartal, und rechnet die Steuer aus dem abgeschnittenen Betrag:

| Kennzahl | Inhalt | Rundung |
| --- | --- | --- |
| 81, 86 | Steuerpflichtige Umsätze 19 % und 7 % | volle Euro, Cent abgeschnitten; Steuer = 19 % bzw. 7 % davon, auf Cent gerundet |
| 87 | Steuerpflichtige Umsätze 0 % (§ 12 Abs. 3 UStG) | volle Euro, Cent abgeschnitten |
| 21, 41, 43, 45, 48, 60 | Umsätze ohne Steuer | volle Euro, Cent abgeschnitten |
| 50 | Minderung der Bemessungsgrundlage bei Forderungsausfall, in 81, 86 und 87 enthalten | volle Euro, Cent abgeschnitten; nie negativ |
| 89, 93 | Innergemeinschaftliche Erwerbe 19 % und 7 % | volle Euro, Cent abgeschnitten; Steuer = 19 % bzw. 7 % davon, auf Cent gerundet |
| 66 | Vorsteuer aus Rechnungen anderer Unternehmer | centgenau |
| 46, 84 | Leistungen nach § 13b | volle Euro, Cent abgeschnitten; nur zusammen mit der Steuer in Kz 47 bzw. 85 gemeldet, das leere Feld als 0 |
| 47, 85, 67 | Steuer und Vorsteuer nach § 13b | centgenau |
| 61, 62 | Vorsteuer aus innergemeinschaftlichem Erwerb, Einfuhrumsatzsteuer | centgenau |
| 64 | Berichtigung des Vorsteuerabzugs nach § 15a UStG, nur [von Hand](umsatzsteuer-abgeben.md#berichtigung-nach--15a-kz-64) | centgenau; zurückzuzahlen mit Minus |
| 39 | Abzug der Sondervorauszahlung (nur letzte Voranmeldung des Jahres, siehe [Dauerfristverlängerung](umsatzsteuer-dauerfrist.md#dauerfristverlängerung)) | centgenau |
| 83 | Verbleibende Umsatzsteuer-Vorauszahlung | Steuer 81 + Steuer 86 + Steuer 89 + Steuer 93 + Kz 47 + Kz 85 − Kz 66 − Kz 67 − Kz 61 − Kz 62 − Kz 64 − Kz 39 |

Ist Kz 83 negativ, heißt die Zeile „Verbleibender Überschuss (Erstattung)“.

Beispiel: Zahlungseingänge zu 19 % mit 2.345,67 € netto ergeben Kz 81 = 2.345 € und eine Steuer von 445,55 €.

## Quellen aufklappen

Unter jeder Kennzahl steht, wie viele Zahlungseingänge, Rechnungen oder Belege dahinterstehen. Ein Klick klappt die Liste auf, jeweils mit Link zur Rechnung, zum Beleg oder, bei einer „Direktbuchung“, zum Bankumsatz.

Die Beträge dort sind centgenau, also vor dem Abschneiden. [Freie Buchungen](buchhaltung-manuell.md) stehen nicht in den Quellen; sie zählen trotzdem und stehen im Journal unter der Herkunft „Manuell“.

<a id="übernahmen-aus-lexoffice"></a>

## Übernahmen aus Lexware Office

Bei der [Migration aus Lexware Office](umzug-buchung.md#wie-gebucht-wird) übernommene offene Posten sind schon in Lexware Office gemeldet und werden nicht doppelt gezählt:

- Übernommene Belege zählen nie für Kz 66.
- Übernommene Rechnungen zählen bei Soll-Versteuerung nicht.
- Bei Ist-Versteuerung zählt der Zahlungseingang auf eine übernommene Rechnung mit, auch in Kz 43 und 48, denn die Steuer war in Lexware Office noch nicht fällig.

## Umbuchung der Steuerkonten im Abschluss

Eine Kanzlei schließt das Jahr, indem sie zum 31.12. die Salden von Umsatzsteuer, Vorsteuer und Vorauszahlungen auf 1789 bzw. 3840 bucht.

Kommt ihr Journal über den [JSON-Eingang](belegimport.md) nach Haben, zählt diese Umbuchung in keiner Kennzahl, auch nicht in der Erklärung, und die [Verprobung](buchhaltung-abgleich.md) prüft sie nicht. Haben erkennt sie an zwei Merkmalen:

- Alle Zeilen stehen auf Umsatz- und Vorsteuerkonten oder auf den Konten, über die die Umsatzsteuer mit dem Finanzamt verrechnet wird. Umsatz- und Vorsteuerkonten sind alle Konten des DATEV-Kontenrahmens ([SKR03](https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11174%20SKR03%20BilrUg.pdf#page=8), [SKR04](https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11175%20SKR04%20BilrUg.pdf#page=5)), die eine Umsatz- oder Vorsteuer nennen, auch die, die Haben selbst nicht bebucht: SKR03 1528–1529, 1548, 1556–1579, 1584–1588, 1725, 1728, 1760–1788, 1794 und 1798; SKR04 1376–1377, 1396–1419, 1431–1434, 1436, 3798, 3800–3839, 3851 und 3865.

    Nicht dazu gehören die Gegenkonten für die Vorsteuer nach § 4 Abs. 3 EStG (SKR03 1580–1582, SKR04 1480–1482) und die Steuerzahlungen an andere Länder.
- Mindestens eine Zeile steht auf einem solchen Verrechnungskonto: Vorauszahlungen, Sondervorauszahlung, „Umsatzsteuer laufendes Jahr“, Vorjahr und frühere Jahre ([SKR03](https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11174%20SKR03%20BilrUg.pdf#page=11) 1780, 1781, 1789, 1790, 1791; [SKR04](https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11175%20SKR04%20BilrUg.pdf#page=14) 3820, 3830, 3840, 3841, 3845).

    Dazu gehören auch Forderungen aus Vorauszahlungen und aus Vorjahren ([SKR03](https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11174%20SKR03%20BilrUg.pdf#page=8) 1545, 1546 und 1539, [SKR04](https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11175%20SKR04%20BilrUg.pdf#page=5) 1420, 1422 und 1425) sowie Verbindlichkeiten aus Vorauszahlungen (SKR03 1797, SKR04 3860).
