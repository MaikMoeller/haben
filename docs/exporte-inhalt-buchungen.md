---
title: "Jahresarchiv: Buchungen, Bank, Protokoll"
description: >-
  Journal, Steuer, Bank, Voranmeldungen, Stammdaten, Protokoll und der Ordner für übernommenen Altbestand im
  Jahresarchiv.
---

# Buchungen, Bank und Protokoll

Diese Seite nennt die Dateien zu Journal, Steuer, Bank, Stammdaten und Protokoll. Dokumente, Anlagen und Kasse stehen unter [Inhalt des Jahresarchivs](exporte-inhalt.md).

## Ordner und Dateien

| Pfad | Inhalt |
| --- | --- |
| `buchungen/journal.csv` | Journal, eine Zeile je Buchungszeile mit Konto, Kontoname, Soll, Haben, Steuerschlüssel und, bei Ist-Versteuerung an der Zahlung, der Bemessungsgrundlage, dazu KOST1 und KOST2, an Steuerzeilen nur KOST1; Gegenbuchungen verweisen auf die Ursprungsbuchung; bei einer GbR mit der Beteiligtennummer der Buchung oder ihrer [nachträglichen Zuordnung](gbr-kapitalkonten.md#nachträglich-zuordnen) |
| `steuer/gewerbesteuer.csv` | [Gewerbesteuer der gewerblichen GbR](gbr-gewerbesteuer.md), nach Übermittlung oder Vermerk im abgegebenen Stand |
| `steuer/gewerbesteuer/` | Nach erfolgreicher Übermittlung aus Haben die GewSt 1 A der GbR als `erklaerung.xml`, Zeitpunkt und Transferticket in `nachweis.json`, soweit vorhanden auch die Serverantwort `antwort.xml` und das Übertragungsprotokoll `protokoll.pdf` |
| `steuer/feststellung.csv` | Nur bei einer GbR mit gespeichertem Verteilungsschlüssel: Gewinn- oder Verlustanteil, [Sonderbetrieb](gbr-sonderbetrieb.md), Gesamtanteil, gegebenenfalls Anteile am Gewerbesteuer-Messbetrag und an der Gewerbesteuer, Einlagen und Entnahmen je Gesellschafter, nach dem Vermerk der Anlage EÜR im abgegebenen Stand ([Feststellung](gbr-kapitalkonten.md#feststellung-für-die-gbr)) |
| `bank/<IBAN>/umsaetze.csv` | Importierte Umsätze je Konto mit Originalbetrag, zugeordnetem und offenem Betrag sowie den Kennzeichnungen `Verrechnet` und `Dublette`. Bestätigte Dubletten haben einen offenen Betrag von 0 €. Ein [ausgeschlossenes Konto](bank-konto-entfernen.md#fremdes-konto-ausschließen) steht in `bank/` nur, wenn ein Umsatz schon einmal zugeordnet, verrechnet oder ausgebucht war |
| `bank/zuordnungen.csv` | Zuordnungen zu Rechnungen, Belegen und Direktbuchungen mit ihrer [Notiz](bank-direkt-buchen.md#eigenes-konto-und-notiz), aufgehobene als Gegenzeile |
| `bank/belege/<Zuordnungs-ID>/` | Externe PDFs zu steuerfreien Direktbuchungen im Zahlungsjahr. Die ID steht in `bank/zuordnungen.csv`. |
| `bank/verrechnungen.csv` | Nur wenn vorhanden: miteinander verrechnete gegenläufige Umsätze mit Notiz, ohne Buchung ([Bank](bank-aufheben.md#gegenläufige-umsätze-verrechnen)); aufgehobene als Gegenzeile |
| `bank/ausbuchungen.csv` | Nur wenn vorhanden: ausgebuchte Reste (Skonto gewährt und erhalten, Forderungsausfall, Nachlass eines Dritten, Kursdifferenz); aufgehobene als Gegenzeile; bei Skonto zu einer Bareinnahme die Nummer im Kassenbuch |
| `bank/importe.csv` | Importierte Auszugsdateien und Kontoabrufe mit SHA-256, Zeitraum, Salden und Hinweisen (die Dateien selbst speichert der Bankimport nicht) |
| `bank/kontoauszuege.csv`, `bank/kontoauszuege/<Auszug-ID>/` | Nur wenn vorhanden: [als Datei hochgeladene Kontoauszüge](bank-kontoauszuege.md), deren Zeitraum das Jahr berührt, mit Salden, Festschreibung und Storno, dazu die Dateien |
| `bank/kontoauszug-umsaetze.csv` | Die Umsätze je Kontoauszug; die Umsatz-ID steht in `bank/<IBAN>/umsaetze.csv` im Archiv des Jahres, in dem der Umsatz gebucht ist |
| `bank/quellen.csv` | Nur wenn vorhanden: Herkunft der abgerufenen Umsätze je Ereignis (Bankabruf, Etsy, PayPal, Stripe, eBay oder REST-Import) mit [Stichtag](bank-abruf.md), Abruf, Umsatz und den gelieferten Referenzen |
| `bank/klaerungen.csv` | Nur wenn vorhanden: je [geklärtem Konflikt](bank-abruf.md#konflikt-klären) im Abruf der bisherige und der gelieferte Umsatz, die Entscheidung und wer wann geklärt hat |
| `bank/von-hand.csv` | Nur wenn vorhanden: [von Hand eingetragene](bank-von-hand.md) Umsätze mit der letzten Fundstelle auf dem Kontoauszug oder in der Kontoübersicht des Anbieters, wer sie wann eingetragen hat und welchen Umsatz ein Storno aufhebt; in `bank/importe.csv` hat jeder einen Import im Format `hand` |
| `umsatzsteuer/<JJJJ-MM>/` | Je Monat die Voranmeldung als `anmeldung.json` (bei mehreren, etwa berichtigten, `anmeldung-1.json`, `anmeldung-2.json` …), `übermittlungen.csv` und je Prüfung oder Übermittlung das ERiC-Protokoll (PDF) sowie das gesendete und empfangene XML; bei einer [Abgabe außerhalb von Haben](elster-vermerken.md#abgabe-außerhalb-von-haben-vermerken) das Übermittlungsprotokoll des Vermerks (PDF), in `übermittlungen.csv` mit Kz 83 und gegebenenfalls „außerhalb von Haben bezahlt“ |
| `lexoffice/` | Nur bei übernommenem Altbestand aus Lexware Office, sevDesk, FastBill und den anderen Umzugsquellen, siehe unten |
| `stammdaten/` | `kontakte.csv` (aktueller Stand, in den letzten Spalten die [Tags](kontakte.md#tags), durch Komma getrennt, und bei Kunden die Kundenart), `kontakt-versionen.csv` (alle Versionen), `bankkonten.csv`, `kostenstellen.csv` (Feld, Kennung, Name, Betrieb oder Sphäre, auch archivierte), `firma.json` (bei mehreren Betrieben mit deren Namen und Einkunftsart); nur wenn vorhanden `kontakt-bankverbindungen.csv` (alle [Bankverbindungen](kontakte-bankdaten.md#bankverbindungen); `kontakte.csv` nennt nur die bevorzugte) und `ustid-bestaetigungen.csv` mit den [Bestätigungen beim BZSt](kontakte-ust-idnr.md#ust-idnr-bestätigen) des Jahres: gesendete Angaben, Status mit Meldung, Vergleich von Name und Anschrift und die Antwort des BZSt unverändert als Nachweis |
| `protokoll/audit.csv` | Änderungsprotokoll des Jahres mit altem und neuem Wert als JSON, in der Reihenfolge der Hash-Kette mit Ketten-Nr., Vorgänger-Hash und Hash; bei [Notizen am Kontakt](kontakte-notizen.md#notizen) ohne Text und bei Unterlagen am [Kontakt](kontakte-notizen.md#unterlagen) und am [Darlehen](bank-darlehen.md#unterlagen) ohne Bezeichnung, Dateiname, Größe und Prüfsumme der Datei, ihr Hash rechnet das und einen ebenfalls weggelassenen Zufallswert mit; lädt die [Steuerberatung](steuerberatung.md) das Archiv, stehen die Werte nur bei Buchhaltung und Stammdaten, beide Hashes, der Digest von Siegeln zu Tabellen ohne Werte und der Prüfwert in `protokoll/pruefwert.txt` und in der Verfahrensdokumentation fehlen; für eine Prüfung (Z3) lädt es deshalb der Inhaber |
| `protokoll/benutzer.csv` | Zur Spalte „Benutzer“ in `audit.csv` findest du hier unter „ID“ die Person, das API-Token oder den Dienst von Haben. Bei Konten stehen Name, Rolle und Zeitpunkt der Anlage und gegebenenfalls der Entfernung dabei. Für entfernte Konten gilt der letzte gespeicherte Stand, bei Konten ohne lokale Rolle (SSO) die Rolle der letzten Anmeldung bis Jahresende. Ältere Einträge können eine E-Mail-Adresse als ID haben. Fehlt eine eindeutige Zuordnung, steht dort „Nicht zugeordnet“. |
| `protokoll/pruefwert.txt` | Prüfwert (Kopf der Hash-Kette) beim Erstellen des Archivs und am Ende des Jahres, zum Aufbewahren außerhalb des Servers |
| `protokoll/versionen.csv` | Eingesetzte Haben- und PostgreSQL-Versionen im Jahr mit Startzeitpunkt, Bestands-Hinweis (sofern vorhanden) und Link auf die Versionshinweise, einschließlich eines noch aus dem Vorjahr laufenden Stands |
| `verfahrensdokumentation.md` | [Verfahrensdokumentation](verfahrensdokumentation.md) in der Fassung vom Tag der Erstellung, mit Stand und Haben-Version |
| `FEHLER.txt` | Nur wenn eine Datei nicht lesbar war, sich ein PDF im Ordner `kasse` nicht erstellen ließ oder ein Bewirtungsbeleg fehlt oder die Rechnung nicht abbildet, obwohl ihr Format geht; mit Liste der betroffenen Dateien |
| `index.xml` | Beschreibung aller CSV-Dateien für die Prüfsoftware, siehe [index.xml für die Prüfsoftware](exporte-aufbewahrung.md#indexxml-für-die-prüfsoftware) |
| `pruefsummen.sha256` | SHA-256 jeder anderen Datei im Archiv |

## Ordner lexoffice

Der Ordner `lexoffice/` enthält, falls du aus Lexware Office umgezogen bist (siehe [Umzug aus Lexware Office](lexoffice.md)):

| Pfad | Inhalt |
| --- | --- |
| `lexoffice/belege/` | Original-PDFs, E-Rechnungs-XML und Anhänge der Belege aus Lexware Office des Jahres |
| `lexoffice/belege.csv` | Je Beleg Art, Richtung, Nummer, Kontakt, Beträge, Status, Zahlungsdatum, Steuersätze und Kategorien als JSON, Dateien mit SHA-256, Lexware-Office-ID, [Dateistand](umzug-abruf.md#dateistand) und bei sevDesk die Tags. „abgelöst“ im Status: Ein späterer Abruf hat die [gebuchte Fassung](lexoffice.md#weiterer-abruf) gebracht |
| `lexoffice/dateistand.csv` | Verlauf des Dateistands von Belegen aus sevDesk, aus dem Accountable-Stapel und aus Lexware Office: fehlende Datei, fehlgeschlagener Abruf, fehlender Anhang, Bestätigung ohne Datei mit Benutzer-ID, Rücknahme einer Bestätigung, nachgeladene Datei |
| `lexoffice/zahlungen.csv` | Einzelzahlungen zu sevDesk-Vorgängen nach Zahlungsdatum: Belegnummer, Betrag, Konto, Umsatz- und Zuordnungs-ID der Quelle; auch später aufgehobene. Welche gelten, nennt `zahlungsstand.csv` |
| `lexoffice/zahlungsstand.csv` | Zahlungsstände zu Belegen des Jahres aus sevDesk und Lexware Office, die ein späterer Abruf nachgetragen hat ([sevDesk](sevdesk-zahlungen.md#zahlungen), [Lexware Office](lexoffice.md#weiterer-abruf)): Zeitpunkt, Status, offener Betrag, Zahldatum und bei sevDesk die Zuordnungs-IDs der Zahlungen, die dazu gehören. `belege.csv` nennt den jüngsten Stand |
| `lexoffice/bankumsaetze.csv` | Bankumsätze aus sevDesk nach Konto und Buchungstag, auch ohne Zuordnung, mit Wertstellung, Gebühr, Status und Umbuchung; ohne die Tage, die der Zeitraum eines Kontoauszugs oder Abrufs in Haben für dasselbe Konto abdeckt |
| `lexoffice/datev-buchungen.csv` | Die Zeilen des DATEV-Buchungsstapels mit Datei und Zeilennummer im Original |
| `lexoffice/auftraege/`, `lexoffice/auftraege.csv` | [Angebote, Auftragsbestätigungen und Lieferscheine](lexoffice.md#angebote-auftragsbestätigungen-und-lieferscheine) aus Lexware Office: die PDFs und je Dokument Datum, Art, Nummer, Kontakt, Status, Beträge, Quell-ID und Dateien mit SHA-256 |
| `lexoffice/originale/<Art>/` | Die unveränderten Originalexporte des Jahres: `datev`, `idea`, `elster`, `kontoauszug`, `storebericht` (Finanzberichte von Google Play und App Store), `sonstiges` |

## Zusätzlich aus sevDesk

Aus sevDesk liegen unter `sevdesk/` außerdem:

- die [Auftragsdokumente](sevdesk-vorlagen.md#angebote-auftragsbestätigungen-und-lieferscheine): `auftraege.csv` mit Spalte „Tags“ und `auftraege/`,
- die [Mahnungen](sevdesk-vorlagen.md#mahnungen) (`mahnungen.csv`) und die [übermittelten Voranmeldungen](sevdesk-vorlagen.md#übermittelte-voranmeldungen) (`voranmeldungen.csv`),
- der Verlauf des Jahres mit Notizen und Einträgen des Systems (`verlauf.csv`), die Notizen je Kontakt als Text (`kontaktnotizen.txt`) und beim Export die Kontaktfelder, die Haben nur archiviert, samt den eigenen (`kontaktfelder.csv`), siehe [Tags, Kontaktfelder und Verlauf](sevdesk-weiteres.md#tags-kontaktfelder-und-verlauf),
- die [versendeten E-Mails](sevdesk-weiteres.md#versendete-e-mails) des Jahres (`emails.csv`),
- die Zeiten des Jahres (`zeiten.csv`) und die Textvorlagen (`textvorlagen.csv`), siehe [Dateiablage, Zeiten und Textvorlagen](sevdesk-weiteres.md#dateiablage-zeiten-und-textvorlagen).

Die Dateiablage liegt unter `lexoffice/originale/sonstiges/`.
