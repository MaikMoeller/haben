---
title: "sevDesk: Verbindung, Abruf und Kontaktdaten"
description: >-
  Schritt 1 und 2 beim Umzug aus sevDesk: was der Abruf holt und wie Artikel, Kontaktrollen, Nummern,
  Zahlungsziel, Skonto, IBAN und E-Mail-Adressen ankommen.
---

# Schritt 1 und 2

> [!WARNING]
> Der Abruf ist gegen die öffentliche OpenAPI-Beschreibung von sevDesk gebaut, mit nachgestellten Antworten getestet und in Teilen an echten Konten der Buchhaltungsversionen 1.0 und 2.0 geprüft; ein vollständiger Umzug wurde noch nicht getestet. Prüfe nach dem Abruf den Punkt „Jeder Beleg hat eine Datei“ und kündige erst, wenn der Abgleich für jedes Jahr aufgeht.

Füge den Token ein und klicke **Prüfen und speichern**. **Alles abrufen** holt dann:

1. **Kontakte:** Organisationen und Personen mit Name, Rolle, erster Adresse, allen E-Mail-Adressen, Telefonnummern und Webseiten, USt-IdNr., Leitweg-ID, IBAN, Zahlungsziel und Skonto, Kunden mit Kundennummer; Ansprechpartner werden keine eigenen Kontakte. Siehe [Kontaktrollen und Nummern](#kontaktrollen-und-nummern-prüfen) und [weitere Kontaktfelder](#weitere-kontaktfelder).
2. **[Artikel](#artikel).**
3. **Rechnungen, Gutschriften und Belege** mit Positionen, dem PDF bzw. der hochgeladenen Datei und bei E-Rechnungen dem XML. Der Abruf markiert keine Rechnung als versendet.

    Belege aus einer Vorlage für wiederkehrende Belege bekommen deren Datei, wenn sie nach dem Hochladen entstanden sind; spätere Dateien holt jeder neue Abruf nach.
4. **[Mahnungen](sevdesk-vorlagen.md#mahnungen)** und **[übermittelte Voranmeldungen](sevdesk-vorlagen.md#übermittelte-voranmeldungen)**.
5. **[Bankumsätze](sevdesk-zahlungen.md#bankumsätze)**, **[Tags, Kontaktfelder und Verlauf](sevdesk-weiteres.md#tags-kontaktfelder-und-verlauf)**, **[Dateiablage, Zeiten und Textvorlagen](sevdesk-weiteres.md#dateiablage-zeiten-und-textvorlagen)**, **[versendete E-Mails](sevdesk-weiteres.md#versendete-e-mails)** und das **Anlagenverzeichnis**, nur ins Archiv. Die Anlagen übernimmst du in [Schritt 4](sevdesk-anlagen.md#schritt-4-anlagen-übernehmen). Die Tags und Notizen der Kontakte stehen danach auch an den Kontakten, und Kopf- und Fußtexte kannst du als [Textbausteine übernehmen](sevdesk-weiteres.md#kopf--und-fußtexte-übernehmen).
6. **Vorlagen** für [wiederkehrende Belege](sevdesk-vorlagen.md#vorlagen-für-wiederkehrende-belege) und [Rechnungen](sevdesk-vorlagen.md#wiederkehrende-rechnungen), angehalten bzw. pausiert.
7. **[Auftragsdokumente](sevdesk-vorlagen.md#angebote-auftragsbestätigungen-und-lieferscheine).**

Bricht der Abruf mit „Liste … unvollständig“ ab, hat sevDesk beim Blättern Einträge verschoben; **Erneut abrufen**.

## Artikel

Haben legt jeden Artikel einmal an; ein weiterer Abruf überspringt ihn, auch wenn du ihn geändert hast. Einen Artikel mit derselben Nummer (ohne Nummer: derselben Bezeichnung) verknüpft Haben und lässt ihn, wie er ist. Inaktive kommen archiviert an.

- **Preis:** der Nettopreis; ist nur ein Bruttopreis gesetzt, ein Artikel mit Endpreis.
- **Einheit** wie beim [CSV-Import](csv-import-artikel.md#artikel). Fehlt sie in Haben, etwa „%“ oder „kg“, bleibt der Artikel draußen: unter **Einstellungen › Stammdaten › Einheiten** anlegen und erneut abrufen.
- **Steuersatz:** 19, 7 oder 0 %; andere übernimmt Haben nicht.
- **Nicht übernommen:** Einkaufspreis, Lagerbestand, Bild und Kategorie. Die offenen Punkte des Abrufs nennen jeden Artikel, der draußen blieb, mit Grund.

## Kontaktrollen und Nummern prüfen

Lieferanten kommen als Lieferanten, Kunden als Kunden. Partner, Interessenten und Kontakte ohne Kategorie kommen als Kunde an, mit Hinweis: Prüfe sie unter **Kontakte**.

Ein erneuter Abruf ergänzt eine eindeutige Rolle, entfernt aber keine. Die Kundennummer aus sevDesk wird Kundennummer, die eigene Nummer eines Lieferanten nicht.

**Debitor und Kreditor** (DATEV-Personenkonten) übernimmt Haben, damit der [DATEV-Export](exporte-personenkonten.md#personenkonten) dieselben Nummern nennt wie der alte Stand bei der Steuerberatung.

Haben setzt eine Nummer nur, wenn der Kontakt noch keine hat, sie im [Bereich](kontakte-felder.md#nummern) liegt und kein anderer Kontakt sie trägt, trug oder mit ihr exportiert wurde; sonst nennt der Abruf Kontakt und Grund, und du entscheidest unter **Kontakte**, mit der Steuerberatung. Nummern gelöschter Kontakte hält Haben frei, weil bei der Steuerberatung noch Buchungen darunter stehen.

## Weitere Kontaktfelder

Die **Käuferreferenz** wird Leitweg-ID, wenn sie die Form einer Leitweg-ID hat (etwa `991-01234-44`), und nur in ein leeres Feld, wie beim [Umzug aus FastBill](fastbill.md#kunden). Mit Leitweg-ID schlägt Haben für den Kunden XRechnung vor. Eine andere Käuferreferenz (etwa „9“) oder eine längere als 46 Zeichen nennt der Abruf beim Kontakt mit Grund; angelegt ist er trotzdem.

**Umsatzsteuerbefreit** übernimmt Haben nicht, weil sevDesk den Grund nicht nennt (etwa eine Befreiung nach § 4 UStG, eine Ausfuhr, Reverse Charge nach § 13b UStG oder Kleinunternehmer nach § 19 UStG): Der Abruf nennt den Kontakt, bis du unter **Kontakte** die Umsatzsteuer selbst wählst.

Das **Zahlungsziel** wird das [Zahlungsziel des Kunden](rechnungen-zahlung.md#zahlungsziel-vom-kunden), 0 Tage heißt sofort fällig.

**Skonto** wird eine Stufe am Kunden und gilt für neue Rechnungen an ihn, wenn die Frist nicht länger als das Zahlungsziel ist ([Skonto](rechnungen-zahlung.md#skonto)), die **IBAN** kommt ohne Leerzeichen an den Kontakt.

Alle drei füllen nur ein leeres Feld: Eigene Werte bleiben, auch „kein Skonto“, und was du in Haben geleert hast, bleibt leer.

Der Abruf nennt beim Kontakt mit Grund, was Haben nicht annimmt:

- **IBAN** mit falscher Prüfziffer,
- **Zahlungsziel**, das keine ganze Zahl von 0 bis 120 ist oder kürzer als die Skontofrist, die schon am Kontakt steht,
- **Skonto** ohne Frist, mit einer Frist über 120 Tage oder über dem eigenen Zahlungsziel des Kunden.

Zahlungsziel und Skonto eines reinen Lieferanten bleiben ohne Hinweis im Archiv. Prüfe die IBAN eines Lieferanten, bevor du überweist: Haben schlägt sie für die [Überweisung](belege-ueberweisen.md#überweisen-sepa-datei) vor.

Für Behörde, Rabatt und BIC hat der Kontakt in Haben kein Feld. Die Mandatsreferenz übernimmt Haben nicht an den Kontakt.

Alle stehen im Archiv und im Jahresexport (`sevdesk/kontaktfelder.csv`). Ein SEPA-Mandat entsteht daraus nicht, weil sevDesk kein Datum der Unterschrift nennt; lege es am Kontakt selbst an ([SEPA-Lastschriftmandate](kontakte-bankdaten.md#sepa-lastschriftmandate)).

## E-Mail-Adressen, Telefonnummern und Webseiten

Haben übernimmt alle gültigen, je Art höchstens fünf, die Hauptadresse zuerst; was fehlt, nennt der Abruf, wenn er den Kontakt ergänzt oder dem Kontakt die Art ganz fehlt.

Die Art in sevDesk bestimmt den Zweck in Haben und damit, [wohin Rechnungen, Mahnungen und Angebote gehen](kontakte-felder.md#e-mail):

| Art in sevDesk | E-Mail in Haben | Telefon in Haben |
| --- | --- | --- |
| Arbeit | Allgemein | Arbeit |
| Privat | Allgemein | Privat |
| Mobil | Allgemein | Mobil |
| Fax | Allgemein | Fax |
| Rechnungsadresse | Buchhaltung; ohne andere Adresse Allgemein | Arbeit |
| Autobox, Newsletter, ohne Art | Allgemein | Arbeit |

Webseiten sind immer Allgemein. Hat ein Kontakt mehrere allgemeine Adressen und keine für die Buchhaltung, gehen Rechnungen an alle, auch beim automatischen Versand.

Der Abruf nennt jeden Kontakt, bei dem Rechnungen, Mahnungen oder Angebote danach an andere Adressen gehen; stell dort den Zweck um, wenn es nicht passt.

Ein erneuter Abruf ergänzt, was in sevDesk neu ist. Was du in Haben geändert oder entfernt hast, bleibt so.

Nur eine ungültige E-Mail-Adresse aus einem früheren Umzug entfernt er, sobald der Kontakt eine gültige hat, und nennt sie: Mit ihr scheitert der ganze Versand.
