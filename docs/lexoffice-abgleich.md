---
title: "Lexware Office: Steuerarten im Abgleich"
description: >-
  Wie Haben bei Lexware Office einordnet: Privates bei GmbH und UG, Steuerarten, Abschlagsrechnungen,
  § 13b, EU-Erwerbe und Einfuhrumsatzsteuer.
---

# Abgleich bei Lexware Office

## Einordnung bei GmbH und UG

Eine GmbH oder UG hat keine Privatsphäre: Was im Einzelunternehmen Privatentnahme hieße, läuft über das Gesellschafter-Verrechnungskonto.

Körperschaftsteuer, Solidaritätszuschlag und Gewerbesteuer samt Zinsen und Säumniszuschlägen mindern das Einkommen nicht ([§ 10 Nr. 2 KStG](https://www.gesetze-im-internet.de/kstg_1977/__10.html), [§ 4 Abs. 5b EStG](https://www.gesetze-im-internet.de/estg/__4.html)). Haben ordnet deshalb bei GmbH und UG nach dem Namen der Kategorie ein:

| Art | Kategorien mit … im Namen |
| --- | --- |
| Gesellschafter (Verrechnungskonto, Einlagen, Entnahmen, Ausschüttungen) | „Gesellschafter“, „Verrechnungskonto“, „privat“, „Einlage“, „Entnahme“, „Ausschüttung“, „Kapitalertragsteuer“, „Einkommensteuer“, „Kirchensteuer“ |
| Stammkapital und Darlehen | „Stammkapital“, „Grundkapital“, „Gezeichnetes Kapital“, „Kapitalerhöhung“, „Kapitalrücklage“, „Kapitaleinlage“, „Darlehen“, „Tilgung“ |
| Körperschaft- und Gewerbesteuer | „Körperschaftsteuer“, „Gewerbesteuer“, „Solidaritätszuschlag“ |
| Geldtransit | „Geldtransit“ |
| bleibt Einnahme bzw. Ausgabe | Kategorien, die außer Gesellschafter oder Darlehen auch Zinsen, Gehalt, Lohn, Geschäftsführer, Vergütung, Miete, Pacht, Gebühr, Provision oder Beratung nennen; Lohnsteuer; jeder Beleg mit Umsatzsteuer |

Neutral ist ein Beleg nur, wenn jede seiner Kategorien es ist. Beim Übernehmen offener Posten sperrt schon eine davon den Beleg, ebenso ein Kredit oder „Tilgung und Zinsen“ in einem Betrag ([Gründe](umzug-offene-posten.md#was-nicht-übernommen-wird)).

Haben ordnet beim Anzeigen ein; ändert sich die Rechtsform in den Firmendaten, ändert sich die Einordnung mit.

## Steuerarten im Abgleich

Die Steuerart einer Rechnung kommt aus Lexware Office, auch für schon abgerufene Belege:

| Steuerart in Lexware Office | Kennzahl |
| --- | --- |
| Netto, Brutto | Kz 81 (19 %), Kz 86 (7 %), sonst „Andere Sätze“ |
| Innergemeinschaftliche Lieferung | Kz 41 |
| Fremdleistung § 13b EU | Kz 21 |
| Bauleistung § 13b | Kz 60 |
| Dienstleistung Drittland | Kz 45 |
| Ausfuhrlieferung Drittland | Kz 43 |
| Photovoltaik 0 % | Kz 87 |
| Steuerfrei | Steuerfrei |
| mit Unterart Fernverkauf oder elektronische Dienstleistung | OSS |

Kz 45 meldet Haben [mit der Rechnung](umsatzsteuer-ohne-steuer.md#umsätze-ohne-steuer-kz-21-41-43-45-48-und-60); hat Lexware Office sie mit der Zahlung gemeldet, weicht Kz 45 zwischen dem Monat der Rechnung und dem der Zahlung ab.

Berichtigungen nach § 17 und von Hand geänderte Voranmeldungen rechnet Haben nicht nach. Fehlen [Buchungen ohne Beleg](lexoffice-sicherung.md#buchungen-ohne-beleg), weichen die Kennzahlen der Ausgaben ab, etwa Kz 66. Mit einem [KI-Assistenten](ki-assistenten-aufgaben.md#voranmeldungen-aus-lexware-office-vergleichen) vergleichst du die Voranmeldungen auch im Gespräch.

## Abschlagsrechnungen

Abschlagsrechnungen zählen in der Umsatzsteuer je Monat auch bei Soll-Versteuerung erst mit der Zahlung, bei einer Teilzahlung anteilig ([§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html)). Kz 21, 41, 45 und 60 zählen weiter im Monat der Rechnung.

Hier kann ein Monat abweichen:

- **Schlussrechnung:** Sie zählt nur mit dem Rest, denn Lexware Office zieht [vollständig bezahlte Abschläge](https://help.lexware.de/de-form/articles/661465-eine-schlussrechnung-in-lexware-office-erstellen-und-abschlage-verrechnen) ab. Hast du neben einem nur teilweise bezahlten Abschlag die ganze Leistung abgerechnet, zählt die Teilzahlung doppelt; prüfe diesen Monat.
- **Abschlag nach der Leistung:** Hast du mit einer Abschlagsrechnung eine schon erbrachte Teilleistung abgerechnet, entsteht die Steuer bei Soll mit der Leistung. Haben erkennt das nicht.
- **Bezahlt, aber ohne Zahlungen im Abruf:** Der Abschlag zählt bei Soll nach dem Belegdatum.
- **Gutschrift zu einem bezahlten Abschlag:** Die Steuer mindert sich erst [mit der Rückzahlung](rechnungen-korrigieren.md#bereits-bezahlte-rechnung) ([§ 17 Abs. 2 Nr. 2 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html)). Zu dieser Gutschrift liefert Lexware Office [keine Zahlung](https://developers.lexware.io/docs/), sie zählt bei Soll nach dem Belegdatum.
- **Mit einer Gutschrift verrechnet:** Abschlag und Gutschrift zählen nicht, soweit kein Geld kam. Erkennt Haben nicht, dass beide zusammengehören, etwa bei einer Sicherung aus der Web-Oberfläche, zählen bei Soll beide nach dem Belegdatum.
- **Steuerfreie Umsätze (Kz 41, 43, „Steuerfrei“):** In der Voranmeldung stehen sie [erst mit der Leistung](umsatzsteuer-ohne-steuer.md#umsätze-ohne-steuer-kz-21-41-43-45-48-und-60), im Abgleich zählt der Abschlag mit der Zahlung, in Kz 41 mit der Rechnung.

In den Summen des Jahres steht jede Abschlagsrechnung nach Belegdatum, auch eine unbezahlte.

## Eingangsbelege nach § 13b und EU-Erwerbe

**Eingangsbelege nach [§ 13b UStG](https://www.gesetze-im-internet.de/ustg_1980/__13b.html) und innergemeinschaftliche Erwerbe ([§ 1a UStG](https://www.gesetze-im-internet.de/ustg_1980/__1a.html))** erkennt Haben am Namen der Kategorie:

| Kategorie in Lexware Office | Bemessungsgrundlage | Steuer und Vorsteuer |
| --- | --- | --- |
| [Leistung aus der EU](https://help.lexware.de/de-form/articles/548215): „Fremdleistungen §13b“, „Beratung §13b“, „Fortbildung §13b“, „Lizenzen und Konzessionen §13b“, „Werbung §13b“ | Kz 46 | Kz 47 und 67 |
| [Leistung aus dem Drittland](https://help.lexware.de/de-form/articles/548216): dieselben Namen mit „Drittland“ | Kz 84 | Kz 85 und 67 |
| [„Bauleistungen §13b“](https://help.lexware.de/de-form/articles/548214) | Kz 84 | Kz 85 und 67 |
| [„Innergemeinschaftlicher Erwerb“](https://help.lexware.de/de-form/articles/548213) zu 19 % | Kz 89 | Kz 61 (nur Vorsteuer) |
| „Innergemeinschaftlicher Erwerb“ zu 7 % | Kz 93 | Kz 61 (nur Vorsteuer) |
| „Innergemeinschaftlicher Erwerb“ zu einem anderen Satz, etwa 16 % im zweiten Halbjahr 2020 | „Andere Bezüge“ | keine |
| jede andere mit „13b“ im Namen | „Andere Bezüge“ | keine |

Der Betrag der Position zählt als Netto, die Steuer rechnet Haben je Beleg dazu. In Kz 66 geht sie nicht ein. Kennt Haben die Kennzahlen nicht, nennt der Abgleich die Kategorie, beim Erwerb mit dem Satz, und das Jahr bleibt unvollständig: Vergleiche diese Belege mit deiner Voranmeldung.

Dasselbe gilt für Kategorien, die nicht in der Tabelle stehen, die eine Sicherung aus der Web-Oberfläche aber als Reverse Charge führt. Erwerbe zu 5 und 16 % meldet Lexware Office in [Kz 95 und 61](https://help.lexware.de/de-form/articles/548036), zu 0 % in [Kz 90](https://help.lexware.de/de-form/articles/548213).

Haben ordnet beim Anzeigen ein; schon hochgeladene oder abgerufene Belege brauchst du nicht neu zu holen.

Hast du einen solchen Beleg bis Version 0.19.1 als [offenen Posten](umzug-offene-posten.md#schritt-3-offene-posten-übernehmen) übernommen, bleibt er in Haben falsch in Netto und Vorsteuer aufgeteilt; der Zahlbetrag stimmt.

## Einfuhrumsatzsteuer

Positionen mit der Kategorie „Einfuhrumsatzsteuer“ zählen mit ihrem Betrag in [Kz 62](https://help.lexware.de/de-form/articles/548036), auch auf einem Beleg mit anderen Positionen. Maßgeblich ist das Belegdatum, auch bei Ist-Versteuerung; Gutschriften mindern Kz 62. In den Summen des Jahres steht der Betrag bei „Ausgaben netto“, nicht bei „Vorsteuer“.
