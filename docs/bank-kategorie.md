---
title: "Einnahme oder Ausgabe auf eine Kategorie buchen"
description: >-
  Umsatz ohne Rechnung auf eine Kategorie buchen: Konten, Voranmeldung und EÜR, steuerfreie Erlöse, Spende und
  Zuschuss.
---

# Auf eine Kategorie buchen

Eine Einnahme ohne Rechnung, etwa die Zahlung eines Privatkunden, oder eine kleine Ausgabe ohne Beleg buchst du unter **Direkt buchen** als **Einnahme oder Ausgabe (Kategorie, Steuersatz)**. Das geht auch als Teil einer Aufteilung.

## So füllst du aus

- **Kategorie:** in einem Suchfeld wählen; die Nummer des Kontos („Telefon (6805)“ in SKR04), die Bezeichnung, die Gruppe oder ein Stichwort („Karton“ für Verpackungsmaterial) finden sie.
- **Steuersatz:** bei Erlösen und sonstigen betrieblichen Erträgen außerdem 19 % oder 7 %. Bei Erlösen entscheidet er über das Konto und nennt deshalb die Nummer: „19 % (4400)“ in SKR04.
- **Eigenes Konto:** Hast du zur Kategorie ein [eigenes Konto](buchhaltung-eigene-konten.md) angelegt, bei Erlösen zu ihrem Steuersatz, wählst du es hier; leer heißt das Konto der Kategorie. In EÜR, BWA und Voranmeldung zählt es wie seine Kategorie.

Gebucht wird nur auf eine Kategorie, nicht frei auf ein Konto mit Steuerschlüssel; für Vorgänge ohne Bankumsatz gibt es [freie Buchungen mit Steuerschlüssel](buchhaltung-manuell.md). Die Karte **Wird gebucht** zeigt vorher, was Haben bucht.

## Konten und Meldung

| Kategorie | SKR03 | SKR04 | Voranmeldung | EÜR (Einzelunternehmen) |
| --- | --- | --- | --- | --- |
| Erlöse 19 % | 8400, Steuer 1776 | 4400, Steuer 3806 | Kz 81 im Monat der Zahlung, bei Ist und Soll | Einnahme netto, Steuer als vereinnahmte Umsatzsteuer |
| Erlöse 7 % | 8300, Steuer 1771 | 4300, Steuer 3801 | Kz 86 im Monat der Zahlung, bei Ist und Soll | ebenso |
| Erlöse als Kleinunternehmer | 8192 | 4184 | – | Einnahme als Kleinunternehmer |
| Sonstige betriebliche Erträge 19 % / 7 % | 8603, Steuer 1776 / 1771 | 4830, Steuer 3806 / 3801 | Kz 81 / 86 im Monat der Zahlung, bei Ist und Soll | Einnahme netto, Steuer als vereinnahmte Umsatzsteuer |
| Steuerfreie Erlöse (§ 4 Nr. 8–29 UStG) | 8100 | 4100 | Kz 48 im Leistungszeitraum | Umsatzsteuerfreie Betriebseinnahme im Zahlungsjahr |
| Nicht steuerbare Einnahme (z. B. Schadenersatz) | 2742 | 4970 | – | [Nicht steuerbare Betriebseinnahme](auswertungen-euer.md#einnahmen-ohne-gesonderte-umsatzsteuer) |
| Karten-Cashback | [8603](https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11174%20SKR03%20BilrUg.pdf#page=27) | [4830](https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11175%20SKR04%20BilrUg.pdf#page=17) | – | [Nicht steuerbare Betriebseinnahme](auswertungen-euer.md#einnahmen-ohne-gesonderte-umsatzsteuer) |
| Spende (erhalten), Zuschuss (ohne Gegenleistung), nur mit [Sphären](buchhaltung-sphaeren.md) | 8603 | 4830 | – | entfällt (GmbH und UG) |
| Ausgabekategorie, z. B. Telefon | Konto der Kategorie ([Belegkategorien](buchhaltung-aufwandskonten.md)) | ebenso | keine Vorsteuer | Ausgabe brutto in der Zeile der Kategorie |

Für Buchungsjahre bis 2024 steht statt 8192 bzw. 4184 das Konto 8195 bzw. 4185 ([Neue Ausgabe des Kontenrahmens](buchhaltung-kontenrahmen.md#neue-ausgabe-des-kontenrahmens)).

??? info "Beispiel: Ein Privatkunde überweist für eine Reparatur 119,00 €, Erlöse 19 %"

    | Konto SKR03 | Konto SKR04 | Soll | Haben |
    | --- | --- | ---: | ---: |
    | 1200 Bank | 1800 Bank | 119,00 | |
    | 8400 Erlöse 19 % USt | 4400 | | 100,00 |
    | 1776 Umsatzsteuer 19 % | 3806 | | 19,00 |

## Was für welche Kategorie gilt

- **Erlöse:** Die Umsatzsteuer entsteht mit der Leistung, nicht mit einer Rechnung (§ 13 Abs. 1 Nr. 1 UStG); an Privatkunden musst du keine Rechnung ausstellen (§ 14 Abs. 2 Satz 1 Nr. 2 UStG).
    - Ohne Rechnung kennt Haben nur den Tag der Zahlung; daran wird die Steuer fällig, bei Ist und bei Soll, auch für eine Anzahlung (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG).
    - Liegt die Leistung bei Soll in einem früheren Monat als die Zahlung, gehört der Umsatz in den Monat der Leistung; dann schreibe besser eine Rechnung.
    - Reverse Charge, innergemeinschaftliche Lieferungen und Ausfuhren erfasst du über eine [Rechnung](rechnungen.md). Für steuerpflichtige Arbeiten an einem Grundstück gilt auch für Privatkunden eine Rechnungspflicht. Als Kleinunternehmer gibt es keinen Steuersatz (§ 19 UStG). [§ 14 Abs. 2 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html)
- **Sonstige betriebliche Erträge:** für steuerpflichtige Erträge außerhalb deines Hauptgeschäfts, etwa die Vergütung für eine gelegentliche Dienstleistung.

    Haben bucht die Umsatzsteuer wie bei Erlösen am Tag der Zahlung; die Hinweise oben zu Anzahlung und Soll-Versteuerung gelten auch hier. Als Kleinunternehmer steht die Kategorie nicht zur Wahl.
    - Manche Erträge sind von der Einkommensteuer befreit, obwohl Umsatzsteuer anfällt (etwa [§ 3 Nr. 72 EStG](https://www.gesetze-im-internet.de/estg/__3.html)). Haben rechnet das nicht heraus; kläre es mit der Steuerberatung.
- **Steuerfreie Erlöse nach § 4 UStG:** Wähle die Kategorie für einen Zahlungseingang, der eine bereits erbrachte steuerfreie Leistung im Inland vollständig bezahlt.

    - Gib **Befreiungsvorschrift** und **Leistungsdatum** ein und bestätige den vollständigen Betrag.
    - Bei einer Aufteilung muss der erfasste Anteil die Leistung vollständig bezahlen.
    - Bei § 4 Nr. 8 Buchstabe a–h, Nr. 9 Buchstabe a und Nr. 10 gibst du zusätzlich an, ob es ein Hilfsumsatz ist.
    - An- und Teilzahlungen erfasst du über die [Rechnung](rechnungen.md).

    Quellen: [§ 19 Abs. 2 UStG](https://www.gesetze-im-internet.de/ustg_1980/__19.html) · [Amtliche Anleitung zur Voranmeldung, Zeile 23](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf?__blob=publicationFile&v=7#page=10)
- **Nicht steuerbare Einnahme:** für betrieblichen Schadenersatz und vergleichbare Entschädigungen ohne Leistungsaustausch, auch als Kleinunternehmer; prüfe das anhand der Abrechnung. Sie zählt weder in der Voranmeldung noch im Gesamtumsatz nach § 19 UStG.

    [UStAE 1.3 Abs. 1](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile&v=57#page=31) · [BMF-Schreiben zur Anlage EÜR 2026](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/2026-09-01-anlage-EUER-2026.pdf?__blob=publicationFile&v=4#page=15)
- **Karten-Cashback:** für eine eigenständige betriebliche Gutschrift des Kartenanbieters ohne Leistungsaustausch. Sie erhöht den Gewinn und bleibt außerhalb der Voranmeldung und des Gesamtumsatzes nach § 19 UStG ([§ 1 Abs. 1 Nr. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__1.html), [§ 19 Abs. 2 UStG](https://www.gesetze-im-internet.de/ustg_1980/__19.html)).

    Für eine Erstattung von Kartenentgelten oder einen Preisnachlass des Lieferanten gilt die zugehörige Ausgabe als Ausgangspunkt.
- **Spende (erhalten)** und **Zuschuss (ohne Gegenleistung):** nur mit eingeschalteten Sphären, siehe [Spende und Zuschuss](#spende-und-zuschuss).
- **Ausgaben:** brutto als Aufwand, ohne Vorsteuer: Die Vorsteuer darfst du nur mit einer Rechnung abziehen (§ 15 Abs. 1 Satz 1 Nr. 1 Satz 2 UStG).

    - Hast du eine, buche sie als [Beleg](belege.md).
    - Nicht direkt buchen lassen sich Anlagegüter und geringwertige Wirtschaftsgüter (Anlagenverzeichnis), die Einfuhrumsatzsteuer (Bescheid des Zolls), Bewirtung (Bewirtungsbeleg, § 4 Abs. 5 Satz 1 Nr. 2 Satz 2 EStG) und Geschenke (Empfänger, § 4 Abs. 7 EStG).
- Bei regulären direkt gebuchten Erlösen und sonstigen betrieblichen Erträgen bucht eine Zahlung in Gegenrichtung, etwa die Erstattung an einen Privatkunden, die Seiten umgekehrt. Sie mindert im Monat der Erstattung die Einnahme und gegebenenfalls die Umsatzsteuer.

## Danach

Bei steuerfreien Erlösen zählt für die Umsatzsteuer das Leistungsdatum. Ist die Voranmeldung oder Jahreserklärung schon abgegeben, weist Haben auf eine mögliche Berichtigung hin. Liegt die Leistung in einem abgeschlossenen Wirtschaftsjahr, sperrt Haben die Buchung auch bei späterer Zahlung.

**Externen Beleg anhängen** — Öffne den gebuchten Umsatz und wähle unter **Zugeordnet** beim steuerfreien Teil **Beleg hochladen (PDF)**. Die Datei (bis 20 MB) bleibt auch nach einer Aufhebung an der ursprünglichen Zuordnung. Sie löst keine weitere Buchung aus.

An der Zuordnung stehen, gesperrt und versiegelt:

- Kategorie, Steuersatz und eigenes Konto,
- bei steuerfreien Erlösen auch Befreiungsvorschrift, Leistungsdatum und gegebenenfalls die Angabe zum Hilfsumsatz.

Bei einer Aufhebung übernimmt die Gegenzeile diese Angaben. Direkt auf Erlöse oder sonstige betriebliche Erträge gebuchte Umsätze erscheinen in den Quellen der [Voranmeldung](umsatzsteuer-rundung.md#quellen-aufklappen) als „Direktbuchung“.

## Spende und Zuschuss

Für eine steuerbegünstigte GmbH oder UG mit eingeschalteten [Sphären](buchhaltung-sphaeren.md) stehen unter **Einnahme oder Ausgabe (Kategorie, Steuersatz)** zwei weitere Kategorien:

- **Spende (erhalten):** Geld ohne Gegenleistung. Beispiel: Eine Nachbarin überweist 50,00 € für die Jugendarbeit.
- **Zuschuss (ohne Gegenleistung):** Geld für die laufende Arbeit. Beispiel: Die Stadt überweist 500,00 € für das laufende Jahr und bekommt dafür keine Leistung.

Beides ist kein Umsatz und steht weder in der Voranmeldung noch im Gesamtumsatz nach § 19 UStG ([§ 1 Abs. 1 Nr. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__1.html), [UStAE 10.2 Abs. 7](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile&v=57#page=445)). Bar erhaltenes Geld trägst du [in der Kasse](kasse-bareinnahme.md#bareinnahme-ohne-rechnung) ein.

Nicht hierher gehören:

- **Sponsoring mit Gegenleistung**, etwa Werbung auf dem Plakat: Schreibe eine [Rechnung](rechnungen.md) oder buche Erlöse.
- **Zuschüsse als Bezahlung** für eine Leistung an den Geldgeber oder an andere, etwa ein Betrag je Teilnehmer, der den Kurspreis senkt ([UStAE 10.2 Abs. 2 bis 6](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile&v=57#page=442)): ebenso.
- **Investitionszuschüsse** für eine Anschaffung: Kläre die Buchung mit der Steuerberatung.
- **Rückzahlbare Mittel:** Sie sind ein [Darlehen](bank-darlehen.md).

Gebucht wird auf „Sonstige betriebliche Erträge“ (SKR03 8603, SKR04 4830). Diese Konten sind eine Vorgabe von Haben, stimme sie mit deiner Steuerberatung ab. Die Art steht vorn im Buchungstext, auch im DATEV-Export. Unter **Auswertungen** nennt die [Berechnungsgrundlage](auswertungen-gesamtumsatz.md#gesamtumsatz-nach--19-ustg) jede Spende und jeden Zuschuss getrennt von Schadenersatz und Erlösen; du findest sie dort mit **Einordnung** „Ausgenommen“.
