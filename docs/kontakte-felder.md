---
title: "Kontakt: alle Felder und was sie bewirken"
description: >-
  Alle Felder eines Kontakts in Haben: Rolle, Nummern, E-Mail-Zweck, Anschrift, USt-IdNr. und Vorgaben für neue Rechnungen.
---

# Felder eines Kontakts

Diese Felder hat ein [Kontakt](kontakte.md). Die selteneren stehen unter [Weitere Angaben](#weitere-angaben).

## Name und Rolle

### Name oder Firma

Pflicht.

### Rolle

**Kunde**, **Lieferant** oder beides; mindestens eine. Kunden stehen bei Rechnungen, Angeboten, Serienrechnungen und Textbausteinen zur Auswahl, Lieferanten bei den [Belegen](belege.md) und Dauerbelegen.

### Sammelkontakt

Nur für Kunden: ein Kontakt für viele Privatkunden, etwa „Webshop-Kunden“. Rechnungen eines Webshops an Käufer ohne USt-IdNr. lassen sich ihm zuordnen, ohne für jede Person einen Kontakt anzulegen ([Sammelkontakt für Privatkunden](rechnungen-fremdsystem-kunden.md#sammelkontakt-für-privatkunden)). Den [Empfänger](rechnungen-fremdsystem-kunden.md#empfänger) einer solchen Rechnung zeigt Haben neben dem Kontakt.

Wer die Rolle Kunde abwählt, verliert das Kennzeichen.

### Kundenart

Nur für Kunden: **Privatperson**, eine Rechtsform wie **GmbH** oder **Einzelunternehmen**, oder **Ungeklärt**.

„Ungeklärt“ gilt, bis du etwas wählst; Haben schließt weder aus dem Namen noch aus der USt-IdNr. auf die Kundenart. Wer die Rolle Kunde abwählt, behält sie gespeichert.

Bestellt ein Geschäftskunde auch privat, leg dafür einen eigenen Kontakt an. Ein [Angebot](angebote.md#angebot-schreiben) übernimmt die Kundenart, an Rechnungen und Umsatzsteuer ändert sie nichts.

### Tags

Zum Ordnen und Filtern, siehe [Tags](kontakte.md#tags).

## Nummern

### Kundennummer

Erscheint auf der Rechnung und in der E-Rechnung. Mit einem Format unter **Einstellungen › Rechnungen › Kundennummern** vergibt Haben sie beim Anlegen selbst, wenn du das Feld leer lässt (siehe unten).

### Lieferantennummer

Frei, z. B. deine Kundennummer beim Lieferanten. Die Nummer, unter der ein Kunde dich führt, gehört in **Unsere Lieferantennummer bei diesem Kunden**.

### DATEV-Debitor, DATEV-Kreditor

Personenkonten für die Steuerberatung, eigene Felder neben Kunden- und Lieferantennummer: beim Kunden der Debitor, beim Lieferanten der Kreditor.

Fünfstellig wie bei DATEV: Debitoren 10000 bis 69999, Kreditoren 70000 bis 99999 ([DATEV-Kontenrahmen SKR 03](https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11174%20SKR03%20BilrUg.pdf) und [SKR 04](https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11175%20SKR04%20BilrUg.pdf)).

Jede Nummer gehört genau einem Kontakt ([Nummer vergeben](#datev-nummer-vergeben)). Mit [Personenkonten im DATEV-Export](exporte-personenkonten.md#personenkonten) ist sie ab dem ersten Export fest; leer vergibt sie der Export.

Die Nummer, die der [Sammelkreditor](exporte-personenkonten.md#personenkonten) des Exports ist oder war, nimmt das Feld nicht an.

### Unsere Lieferantennummer bei diesem Kunden

Die Nummer, unter der dich der Kunde als Lieferanten führt; größere Kunden ordnen Rechnungen damit zu. Steht im Kopf der Rechnung als „Lieferantennummer“ und in der E-Rechnung.

### Leitweg-ID

Nur bei Rechnungen an Behörden und andere öffentliche Auftraggeber nötig. Steht auf der Rechnung und in der E-Rechnung.

### USt-IdNr.

Form `DE123456789`, steht dann auf der Rechnung. Leerzeichen, Punkte und Bindestriche nimmt Haben beim Tippen heraus, vor neun Ziffern allein setzt es `DE`.

Beim Speichern prüft Haben den Aufbau:

- **Deutschland:** neun Ziffern nach `DE`, die erste keine 0, die letzte ist die Prüfziffer ([Konstruktionsregeln der UID](https://www.bmf.gv.at/dam/jcr:d6794f8f-d321-43df-9840-1a841f9bf5dc/BMF_UID_Konstruktionsregeln_Stand_November%202020.pdf), DE). Beides prüfen das Formular und der [CSV-Import](csv-import-kontakte.md#kontakte), nicht die [REST-API](api-kontakte.md).
- **Andere EU-Mitgliedstaaten und Nordirland (`XI`):** Aufbau laut BZSt.
- **Länder außerhalb der Tabelle:** Haben nimmt die Nummer ungeprüft.

Eine gespeicherte, die nicht passt, hält das Speichern anderer Felder nicht auf; erst wer die Nummer ändert, braucht eine passende.

Gibt es sie schon bei einem anderen Kontakt, weist Haben mit Link darauf hin; gespeichert wird trotzdem. Die Nummer eines anderen EU-Mitgliedstaats oder Nordirlands (`XI`) [bestätigt das BZSt](kontakte-ust-idnr.md).

### IBAN

Beim Anlegen und im Dialog „Kontakt bearbeiten“ eines Belegs im Formular; dort ist es die bevorzugte, eine andere ersetzt sie. Auf der Seite des Kontakts steht dafür die Karte [Bankverbindungen](kontakte-bankdaten.md#bankverbindungen). Hilft beim Bankabgleich.

Deutsche IBANen stehen beim Tippen gleich in Vierergruppen (`DE00 XXXX XXXX …`), und das Feld nimmt nach dem Ländercode nur Ziffern und nicht mehr als die zweiundzwanzig Zeichen einer deutschen IBAN an.

Beim Speichern prüft Haben Form und Prüfziffer (ISO 13616) wie beim Überweisen.

Eine gespeicherte IBAN, die nicht passt, hält das Speichern anderer Felder nicht auf.

## Erreichbarkeit und Anschrift

E-Mail, Telefon und Webseite haben je höchstens fünf Zeilen, ein Kontakt also insgesamt höchstens fünf E-Mail-Adressen.

### E-Mail

Je Zeile eine Adresse mit Zweck: **Allgemein**, **Angebote**, **Buchhaltung**, **Mahnungen** oder **E-Rechnung**.

Am [Sammelkontakt](rechnungen-fremdsystem-kunden.md#buchung-und-mahnung) zählen für Zahlungserinnerung, Mahnung und Ratenbrief nur die Angaben des Empfängers auf der Rechnung.

Der Versand nimmt die spezifischste Stufe mit Adressen, die allgemeineren bekommen dann keine Kopie: Rechnung an E-Rechnung, sonst Buchhaltung, sonst Allgemein; Mahnung und Ratenzahlung an Mahnungen, sonst Buchhaltung, sonst Allgemein; Angebot und Auftragsbestätigung an den Ansprechpartner am Beleg, sonst Angebote, sonst Allgemein.

Steht auf dem Beleg eine Adresse, die der Kontakt nicht mehr führt, geht sie mit; führt er sie, hat aber keine Stufe mit Adressen, geht sie bei Rechnung, Mahnung und Ratenzahlung mit, bei Angebot und Auftragsbestätigung nie.

Für die E-Rechnung gilt die erste E-Rechnungs-Adresse als elektronische Adresse des Käufers (BT-49), ohne eine solche die erste Adresse; die Buchhaltung als Kontakt-E-Mail (BT-58), sonst Allgemein.

### Telefon

Je Zeile eine Nummer mit Zweck **Arbeit**, **Mobil**, **Privat** oder **Fax**, frei mit Ziffern, Leerzeichen und `+ ( ) / - .`, z. B. `+49 941 123456`.

Die erste Nummer steht in der Kontaktliste unter der E-Mail und lässt sich suchen, aber nicht auf Rechnungen; für eine Person bei der Firma gibt es die [Ansprechpartner](kontakte-ansprechpartner.md#ansprechpartner).

### Webseite

Je Zeile eine Adresse ohne Leerzeichen, z. B. `www.kunde.de`. Ohne Zweck.

### Adresszusatz

Optional, etwa c/o oder Gebäude; die Abteilung einer Person trägst du am [Ansprechpartner](kontakte-ansprechpartner.md#ansprechpartner) ein. Steht im PDF als eigene Zeile vor der Straße und in der E-Rechnung.

Hätte die Anschrift damit mehr als sechs Zeilen, steht er im PDF hinter der Straße, etwa `Hafenweg 3 // Hinterhaus`; ein c/o behält seine Zeile.

### Straße und Hausnummer, PLZ, Ort

Für das Festschreiben vollständig nötig, außer bei einer [Kleinbetragsrechnung](rechnungen-festschreiben.md#kleinbetragsrechnung). Eine deutsche PLZ hat fünf Ziffern, im Ausland ist sie frei, etwa `SW1A 1AA`.

Nach einer deutschen PLZ schlägt das Ortsfeld die Orte dazu vor (siehe unten).

### Land

Auswahl mit Suche nach dem Namen oder dem Code aus zwei Buchstaben (ISO 3166-1), Vorgabe Deutschland. Andere Länder erscheinen ausgeschrieben in der Anschrift.

## Vorgaben für neue Belege

### Bestellnummer des Kunden, Vertragsnummer

Vorgabe für neue Rechnungen, Angebote, Auftragsbestätigungen und wiederkehrende Rechnungen (siehe [Bestellung und Vertrag](kontakte-rechnungen.md#bestellung-und-vertrag)).

### Standardformat für Rechnungen

ZUGFeRD, XRechnung (CII), XRechnung (UBL) oder „wie in den Einstellungen“.

### Sprache von Rechnungen und Angeboten

Deutsch oder Englisch, siehe [Rechnungen auf Englisch](rechnungen-ausland.md#rechnungen-auf-englisch).

### Anrede

Freitext, etwa „Sehr geehrte Frau Muster“, praktisch bei Einzelunternehmen ohne eigenen [Ansprechpartner](kontakte-ansprechpartner.md#ansprechpartner). Der [Platzhalter](rechnungen-platzhalter.md#platzhalter) `{anrede}` setzt sie ein, wenn am Beleg keine Person gewählt ist.

Sonst steht sie weder im PDF noch in der E-Rechnung.

### Zahlungsziel in Tagen

Ganze Tage von 0 bis 120, leer gilt das Ziel aus den Einstellungen. Neue Rechnungen und neue wiederkehrende Rechnungen an diesen Kunden beginnen damit (siehe [Zahlungsziel vom Kunden](rechnungen-zahlung.md#zahlungsziel-vom-kunden)).

### Skonto

„wie in den Einstellungen“ oder „eigenes für diesen Kunden“ mit bis zu drei Stufen; ohne Stufe bekommt der Kunde kein Skonto (siehe [Skonto](rechnungen-zahlung.md#skonto)).

### Umsatzsteuer

„wie in den Einstellungen“ oder eine Behandlung wie im [Editor](rechnungen-umsatzsteuer.md#umsatzsteuer-auf-der-rechnung), etwa „Bauleistung, Kunde schuldet die Steuer“ für einen Bauträger; bei „Steuerfreie Leistung“ dazu die Befreiungsvorschrift.

„Schadensersatz oder Mahnkosten“ betrifft einen einzelnen Vorgang und steht hier gesperrt, den Grund bei „Steuerfrei mit Vorsteuerabzug“ wählst du im Beleg.

Neue Rechnungen, Angebote und wiederkehrende Rechnungen an diesen Kunden beginnen damit (siehe [Umsatzsteuer vom Kunden](rechnungen-umsatzsteuer.md#umsatzsteuer-vom-kunden)).

### Bevorzugtes Zahlungskonto

Nur mit weiteren Zahlungskonten: dein Konto, das neue Rechnungen und Angebote an diesen Kunden vorschlagen, im Beleg änderbar (siehe [Zahlungskonto](rechnungen-zahlungswege.md#zahlungskonto)).

### Markenprofil

Nur mit mehreren Markenprofilen: das Profil, das neue Rechnungen, Angebote und Serienrechnungen an diesen Kunden vorschlagen, im Beleg änderbar (siehe [Markenprofile](beleggestaltung-marken.md#markenprofile)).

## Ort zur PLZ

Nach einer vollständigen deutschen PLZ listet das Ortsfeld die Orte dazu auf; gewählt wird per Maus oder Tastatur.

Der Vorschlag liest nur eine Liste, die mit Haben kommt, und fragt nichts nach außen; ein getippter Ort bleibt stehen, auch wenn die Liste ihn nicht kennt. Die Liste ist nicht vollständig.

Sie beruht auf dem Postal-Codes-Export von [GeoNames](https://www.geonames.org/) ([DE.zip](https://download.geonames.org/export/zip/)) unter [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Haben hat ihn bearbeitet: Firmen und Behörden mit eigener PLZ sind herausgefiltert, die Schreibweise ist vereinheitlicht. Sie kommt mit jedem Release neu aus GeoNames ([Veröffentlichen](entwicklung-veroeffentlichen.md#veröffentlichen)); Datenstand und SHA-256 der Quelle stehen in `scripts/plz-orte/quelle.json`.

## Weitere Angaben

Das Seltene steht im Formular eingeklappt unter **Weitere Angaben**; die Überschrift nennt, was dort gesetzt ist:

- immer: DATEV-Debitor und -Kreditor, Stundensatz, Leitweg-ID, Bestell- und Vertragsnummer, Unsere Lieferantennummer bei diesem Kunden, Umsatzsteuer, Standardformat, Zahlungsziel, Skonto,
- mit weiteren Zahlungskonten das bevorzugte Zahlungskonto, mit mehreren Markenprofilen das Markenprofil,
- bei Kunden der Schalter [Zahlungserinnerungen vorbereiten](rechnungen-mahnen.md#zahlungserinnerungen-vorbereiten-lassen), bei Lieferanten der [Vermerk zur E-Rechnung](belege-e-rechnung.md#rechnungen-ohne-e-rechnung-ab-2027).

Die Umsatzsteuer steht nur auf der Seite des Kontakts, nicht in den Dialogen „Neuen Kunden anlegen“ und „Kontakt bearbeiten“ eines Belegs; dort bleibt sie, wie sie ist. Verlässt du das Formular mit ungespeicherten Änderungen, [fragt Haben nach](rechnungen-entwurf.md#ungespeicherte-änderungen).

## Kundennummern automatisch

Unter **Einstellungen › Rechnungen › Kundennummern** trägst du ein Format wie `K-{NNNN}` und die nächste laufende Nummer ein. Legst du dann einen Kontakt ohne Kundennummer an, vergibt Haben die nächste (`K-0001`, `K-0002` …); das Formular zeigt sie vorab an.

Welche Platzhalter gehen, steht unter [Kundennummern](einrichtung-nummern.md#kundennummern). Eine eingetragene Nummer bleibt, wie sie ist; einem reinen Lieferanten vergibt Haben keine. Leeres Format schaltet die automatische Vergabe ab.

## DATEV-Nummer vergeben

Hat der Kontakt noch keine Nummer, nennt das leere Feld **DATEV-Debitor** bzw. **DATEV-Kreditor** die Nummer, die auch der [Export](exporte-personenkonten.md#personenkonten) nähme: die nächste freie oder, mit dem dort beschriebenen Schalter, die Kunden- bzw. Lieferantennummer.

**Nummer vergeben** trägt sie ein, vergeben ist sie mit dem Speichern: Hat sie bis dahin ein anderer Kontakt, nimmt Haben die nächste freie.

Trägst du selbst eine Nummer ein, die schon ein Kontakt hat, nennt ihn die Meldung am Feld mit Link.

Wählst du eine Rolle ab, verschwindet ihr Feld, die gespeicherte Nummer bleibt.

## Artikel mit Rabatt

Ist der Bereich **Artikel** eingeblendet, zeigt die Karte **Artikel mit Rabatt** die [Rabatte dieses Kunden](rechnungen-artikel.md#rabatte-je-kunde). Ein Klick auf den Artikel öffnet ihn zum Bearbeiten.

## Versionen

Jede Änderung am Kontakt erhöht seine Versionsnummer, der vorige Stand bleibt als Version erhalten. Die Detailseite listet alle Versionen mit Zeitpunkt.

## Externe Referenz

Legt ein Dienst Kontakte über die [REST-API](api-kontakte.md#externe-referenz-am-kontakt) an, kann er an jedem eine eigene Kennung hinterlegen und den Kontakt darüber wiederfinden. In Haben selbst ist sie nicht zu sehen.
