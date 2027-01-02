---
title: "Abschlagsrechnung, Schlussrechnung, Vorauszahlung"
description: >-
  In Teilen abrechnen: Abschlags- und Schlussrechnung, wann die Umsatzsteuer entsteht, Vorauszahlung vor der Leistung und Abschläge in Fremdwährung.
---

# Abschläge und Vorauszahlung

So rechnest du einen Auftrag in Teilen ab oder versteuerst eine Zahlung, die vor der Leistung kommt.

## Abschlags- und Schlussrechnung

Bei größeren Aufträgen rechnest du in Teilen ab: zuerst Abschlagsrechnungen, am Ende eine Schlussrechnung über alles.

1. **Abschlagsrechnung:** Neue Rechnung, unter **Rechnungsart, E-Rechnung und Sprache** bei **Rechnungsart** „Abschlagsrechnung“ wählen und den Teilbetrag als Position eintragen, z. B. „1. Abschlag 30 % gemäß Angebot AN-2026-004“.

    Gibt es ein Angebot, wählst du es unter **Angebot** oder legst den Abschlag im Angebot an ([In Abschlägen abrechnen](angebote-abrechnen.md#in-abschlägen-abrechnen)); mit [Zahlungsplan](angebote-positionen.md#zahlungsplan) rechnet Haben den Betrag selbst aus.

2. **Schlussrechnung:** In der Abschlagsrechnung bzw. im Angebot **Schlussrechnung erstellen** oder bei einer neuen Rechnung „Schlussrechnung“ wählen.

    Haben schlägt die offenen Abschlagsrechnungen des Angebots, sonst des Kunden zum Abzug vor; per Häkchen wählst du sie ab oder an. Unter **Positionen** steht die gesamte Leistung, die Abzüge setzt Haben je Abschlagsrechnung und Steuersatz darunter.

Im XML stehen alle abgezogenen Abschlagsrechnungen mit Nummer und Datum in den Positionen. ZUGFeRD und XRechnung CII nennen im Rechnungskopf die erste davon, beim Storno die stornierte Schlussrechnung. XRechnung UBL nennt dort alle Bezugsrechnungen.

## Wann die Umsatzsteuer entsteht

Die Grundlage sind [§ 13 Abs. 1 Nr. 1 Buchst. a UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html) und [Abschnitt 13.5 UStAE](https://ao.bundesfinanzministerium.de/usth/2023/A-Umsatzsteuergesetz/IV-Steuer-und-Vorsteuer/Paragraf-13/ae-13-5.html).

### Anzahlung vor Leistung (Vorgabe)

Die Steuer entsteht mit dem Zahlungseingang, bei Teilzahlung anteilig, bei Soll spätestens mit der Schlussleistung. Bei steuerfreien Umsätzen und Ausfuhr meldet erst die Schlussrechnung die ganze Leistung in [Kz 48 bzw. 43](umsatzsteuer-ohne-steuer.md#umsätze-ohne-steuer-kz-21-41-43-45-48-und-60).

### Teilleistung bereits erbracht

Haken setzen und den Leistungstag unter **Leistung von** eintragen (bei einem Zeitraum zählt **Leistung bis**), nicht nach dem Rechnungsdatum. Bei Soll entsteht die Steuer mit der Teilleistung.

### Schlussrechnung

Es zählt der eingetragene Leistungstag, sonst das Rechnungsdatum. Aus einem Angebot schlägt der Entwurf heute vor; trag vor dem Festschreiben den tatsächlichen Tag ein.

Bei Soll wird dann auch die Steuer auf noch unbezahlte Anzahlungen fällig. Nach einem Wechsel der Versteuerungsart gilt das Verfahren des Leistungsjahres ([UStAE 13.6 Abs. 3](https://ao.bundesfinanzministerium.de/usth/2023/A-Umsatzsteuergesetz/IV-Steuer-und-Vorsteuer/Paragraf-13/ae-13-6.html)).

## Buchung bei GmbH und UG

GmbH und UG buchen eine Anzahlungsanforderung erst mit der Zahlung, als erhaltene Anzahlung; Buchung und Bilanzierung stehen unter [Anzahlungen vor Leistung](buchhaltung-anzahlungen.md).

Eine Bank- oder Barzahlung vor dem Leistungstag einer solchen Schlussrechnung lässt sich nicht zuordnen; nimm dafür eine Abschlagsrechnung.

### Schlussrechnung ersetzen

Das Storno einer Schlussrechnung nimmt bei GmbH und UG die erbrachte Leistung nicht zurück. Einen Ersatz nach dem Storno nimmt Haben nur mit:

- denselben Abschlägen und demselben Kunden,
- derselben Steuerbehandlung,
- demselben Leistungstag und denselben Beträgen je Satz.

Bisherige Zahlungen zählen auf den offenen Rest, das Storno eröffnet keine Erstattung. Ist die Schlussrechnung oder ein abgezogener Abschlag korrigiert, lehnt Haben den Ersatz ab.

Eine echte Entgeltminderung braucht eine eigene, datierte [Korrektur](rechnungen-korrigieren.md) ([§ 17 Abs. 1 Satz 8 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html)).

## Regeln für den Abzug

- Abziehen lassen sich nur festgeschriebene, nicht stornierte Abschlagsrechnungen desselben Kunden mit derselben Umsatzsteuer-Behandlung, jede nur einmal.
- Die Abschläge dürfen die Gesamtleistung nicht übersteigen; ein Rest von 0 € ist erlaubt.

### Angebot und Schlussrechnung

- Das Angebot einer Rechnung muss festgeschrieben sein, zum selben Kunden gehören und darf weder abgelehnt noch durch eine [neue Revision](angebote-versenden.md#neue-revision) ersetzt sein.
- Eine Schlussrechnung zu einem Angebot muss alle festgeschriebenen Abschläge dieses Angebots abziehen, außer ganz zurückgenommenen.
- Ist ein Angebot mit einer Schlussrechnung oder einer Rechnung über alles abgerechnet, lässt sich keine weitere Rechnung dazu festschreiben, bis diese storniert ist.

### Nach einer Korrektur

Hast du eine Abschlagsrechnung [korrigiert](rechnungen-korrigieren.md), zieht die Schlussrechnung je Steuersatz nur ab, was nach den festgeschriebenen Korrekturen übrig ist ([§ 14 Abs. 5 Satz 2 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html)).

Ein ganz zurückgenommener Steuersatz fehlt im Abzug, eine ganz zurückgenommene Abschlagsrechnung in der Auswahl. Eine Überzahlung zieht sie nicht ab, die [zahlst du zurück](rechnungen-korrigieren.md#bereits-bezahlte-rechnung).

Kommt die Korrektur erst, wenn die Schlussrechnung schon als Entwurf gespeichert ist, weist Haben darauf hin und zieht beim Speichern oder Festschreiben im Editor den neuen Betrag ab.

### Abschlag ändern nach dem Abzug

Eine abgezogene Abschlagsrechnung lässt sich erst stornieren oder korrigieren, wenn die Schlussrechnung storniert ist. GmbH und UG korrigieren stattdessen die Schlussrechnung: Nach einer Korrektur am Abschlag lehnt Haben den Ersatz ab (siehe [Schlussrechnung ersetzen](#schlussrechnung-ersetzen)).

## Abschläge in Fremdwährung

Für Kunden im Ausland rechnest du auch in Fremdwährung in Abschlägen ab, wenn keine deutsche Umsatzsteuer anfällt, etwa bei einer Leistung an einen Kunden in der Schweiz.

Ebenso geht eine **Teilleistung** mit deutscher Umsatzsteuer bei Soll-Versteuerung: Ihre Steuer entsteht mit der Leistung, der Kurs ist der des Leistungsmonats.

> [!IMPORTANT]
> Eine **Anzahlung vor Leistung mit deutscher Umsatzsteuer** gibt es in Fremdwährung nicht. Rechne dann in Euro ab oder teile die Leistung als Teilleistung ab; Haben sagt es beim Festschreiben.

### Warum das nicht geht

Bei einer Anzahlung entsteht die Steuer erst mit der Zahlung, umgerechnet mit dem Kurs des Monats, in dem das Geld kommt ([§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4](https://www.gesetze-im-internet.de/ustg_1980/__13.html), [§ 16 Abs. 6 Satz 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__16.html)).

Dieser Monat steht beim Ausstellen der Abschlagsrechnung noch nicht fest, und die Rechnung muss ihren Steuerbetrag in Euro zeigen ([Art. 230 MwStSystRL](https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:32006L0112), [§ 14 Abs. 4 Nr. 8 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html)).

### Umrechnung

- Abziehen lässt eine Schlussrechnung nur Abschlagsrechnungen **derselben Währung**.
- Ohne deutsche Umsatzsteuer rechnet Haben die Anzahlung zum Kurs der Abschlagsrechnung um, auch wenn der Kunde erst im Folgemonat zahlt. Für den Rest gilt der Kurs der Schlussrechnung.
- In den [Kennzahlen 43, 45 und 48](umsatzsteuer-ohne-steuer.md#umsätze-ohne-steuer-kz-21-41-43-45-48-und-60) setzt Haben für Anzahlung und Rest dieselben Euro-Beträge an wie im Journal.
- Ein [Angebot in Fremdwährung](angebote-positionen.md#angebote-in-fremdwährung) bekommt seinen Zahlungsplan nur ohne deutsche Umsatzsteuer.

Bei GmbH und UG bucht Haben die vollständig bezahlte Anzahlung bis zur Leistung als [erhaltene Anzahlung](buchhaltung-anzahlungen.md), mit dem Euro-Betrag der Abschlagsrechnung.

Die [Kursdifferenz](bank-skonto.md#kursdifferenz-bei-fremdwährung) zum Bankeingang ist am Zahlungstag Aufwand oder Ertrag. Liegt zwischen Zahlung und Leistung ein Jahreswechsel, stimme diesen Ansatz mit deiner Steuerberatung ab.

## Vorauszahlung auf normale Rechnungen

Zahlt der Kunde vor der Leistung, ohne dass du einen Abschlag angefordert hast:

1. Den Leistungstag unter **Leistung von** eintragen (bei einem Zeitraum zählt **Leistung bis**).
2. Die Zahlung mit ihrem tatsächlichen Tag zuordnen.

Dann versteuert Haben den Betrag im Voranmeldungszeitraum des Zahlungseingangs, auch bei Soll ([§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html)); die Restzahlung wird nicht erneut besteuert.

Sind beide Felder leer, behandelt Haben eine frühere Zahlung nicht als Vorauszahlung. Das gilt für Rechnungen in Euro mit regulärer deutscher Umsatzsteuer.

**Beispiel:** Leistung und Rechnung am 20. Januar über 700 € netto und 133 € Steuer, Zahlung am 13. Dezember des Vorjahres: Die 133 € Steuer gehören in die Voranmeldung für Dezember.

GmbH und UG führen den Nettobetrag bis zur Leistung als [erhaltene Anzahlung](buchhaltung-anzahlungen.md); die EÜR bleibt beim Zufluss ([§ 11 Abs. 1 EStG](https://www.gesetze-im-internet.de/estg/__11.html)).

### Ohne Leistungstag festgeschrieben

Eine früher ohne Leistungstag festgeschriebene Rechnung stornierst du im Monat der Leistung, stellst sie mit Leistungszeitraum neu aus und ordnest die Zahlung der neuen Rechnung zu. Ist der Monat des Zahlungseingangs schon gemeldet, zeigt die [Seite des Monats](umsatzsteuer-abgeben.md#berichtigte-anmeldung) die Abweichung zur Berichtigung.
