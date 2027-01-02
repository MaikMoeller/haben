---
title: "Werkzeuge für KI-Assistenten in Haben"
description: >-
  Welche Werkzeuge Haben einem KI-Assistenten über MCP anbietet, von offenen Posten und Fristen bis BWA, Lohn
  und dem Umzug aus Lexware Office.
---

# Werkzeuge

Ab Werk liest der Assistent nur. Buchen, Festschreiben, Stornieren, Löschen, Mails versenden und alles, was an ELSTER geht, machst du immer selbst in Haben.

| Werkzeug | Liefert |
| --- | --- |
| `uebersicht` | aktuelle Voranmeldung mit Zahllast und Fälligkeit, offene und überfällige Rechnungen, Umsatz netto im Monat und im Vormonat (Erlöskonten nach Buchungsdatum wie die Übersicht), Belege zu prüfen, Bankumsätze ohne Zuordnung, ausstehende AfA, Einspruchsfristen, ELSTER-Zertifikat, nächste Fristen |
| `fristen` | offene Steuerfristen und mit eigener Art die Hinterlegung des Jahresabschlusses (GmbH, UG), die letzten Kündigungstage laufender [Verträge](fristen.md#vertragsfristen) und der Ablauf von Freigaben zum Kontoabruf, auf Wunsch auch Erledigtes der letzten 60 Tage |
| `offene_posten` | offene Forderungen und Verbindlichkeiten mit Summen und Tagen über Fälligkeit |
| `liquiditaet` | [Liquiditätsvorschau](liquiditaet.md) wie auf der Seite, mit Tiefpunkt, Warnung vor dem Mindestbestand und Posten samt Link zur Quelle; `skonto` nimmt Verbindlichkeiten zum Skonto-Termin, `szenario` und `tage` rechnen daneben, dass [ein Kunde später zahlt](liquiditaet-szenarien.md#szenario-kunde-zahlt-später), `ohnePlanposten` lässt [Planposten](liquiditaet-szenarien.md#szenario-ohne-planposten) weg |
| `ueberfaellige_rechnungen` | überfällige Rechnungen mit letzter Mahnstufe, „nicht mahnen bis“ und dem überfälligen Teil, bei einer [Ratenzahlung](rechnungen-raten.md#ratenzahlung) nur die fehlenden Raten |
| `rechnungen` | Ausgangsrechnungen, filterbar nach Status, Jahr und Kunde oder Rechnungsnummer |
| `lieferscheine` | festgeschriebene [Lieferscheine](lieferscheine.md#lieferscheine), filterbar nach Jahr und Nummer, Kunde, Auftragsbestätigung oder Rechnung |
| `lieferschein` | ein Lieferschein mit Positionen und Mengen, im Entwurf zu einer Auftragsbestätigung mit bestellter und gelieferter Menge und dem Hinweis bei Übermenge |
| `belege` | Belege zu prüfen, gebucht oder alle |
| `beleg` | ein Beleg mit Positionen, Beträgen je Steuersatz, Privatanteil, Vorsteueranteil, dem Stand der [Angaben zur Bewirtung](belege-bewirtung.md) und den offenen Punkten vor dem Buchen |
| `konten` | der Kontenrahmen mit den Konten, die Haben kennt, den [Belegkategorien](buchhaltung-aufwandskonten.md) mit ihrem Konto und den [eigenen Konten](buchhaltung-eigene-konten.md) |
| `bankumsaetze_ohne_zuordnung` | Bankumsätze ohne Zuordnung je Konto, mit Status, [Vorschlag](ki-assistenten-aufgaben.md#bankabgleich-im-gespräch) und Link |
| `umsatzsteuer_voranmeldung` | Kennzahlen eines Monats oder Quartals mit Vorprüfung und Abgleich mit dem Journal |
| `ustva_ausfuellliste` | Werte der Voranmeldung zum Eintragen in Mein ELSTER, in der Reihenfolge des Formulars, siehe [Mein ELSTER mit KI-Assistent](elster-mit-assistent.md) |
| `ustid_bestaetigungen` | letzte [Antwort des BZSt](kontakte-ust-idnr.md#ust-idnr-bestätigen) je USt-IdNr. oder die Nummern der nächsten Zusammenfassenden Meldung ohne frische gültige Antwort; fragt nie selbst beim BZSt |
| `kontakte` | [Kontakte](kontakte.md) nach Name, Kunden- oder Lieferantennummer oder USt-IdNr., ohne archivierte: ID, Name, Nummern, Anschrift, USt-IdNr. und ob Kunde oder Lieferant |
| `artikel` | der [Artikelkatalog](rechnungen-artikel.md#artikelkatalog) ohne archivierte Artikel, filterbar nach Nummer oder Bezeichnung: Nummer, Bezeichnung, Beschreibung, Einheit, Einzelpreis, Steuersatz und [Pflichtfelder](rechnungen-artikel.md#pflichtfelder) |
| `bwa` | [BWA](bwa.md) eines Monats, Quartals oder Jahres mit den Zahlen der Seite: Form (43 oder 01), Zeilen, Kennzahlen, kumulierte Werte und Unvollständiges; `vergleich` nimmt `vorjahr` (Standard), `vorperiode`, `plan` oder `keiner`, `zeile` zerlegt bei Form 43 die Abweichung einer Zeile wie „Warum?“ auf der Seite und nennt mit `plan`, woraus der Planbetrag besteht |
| `kunden` | [Kundenauswertung](auswertungen-kunden.md#kunden) eines Monats, Quartals oder Jahres mit den Zahlen der Seite: Umsatz netto, [Status](auswertungen-kunden.md#status-eines-kunden) und Zahlungsverhalten je Kunde, dazu der Anteil der größten ein, drei und fünf; `status` nimmt etwa nur die eingeschlafenen, `schwelle` die Monate ohne Rechnung (Standard 3); Summen und Anteile gelten immer für alle Kunden |
| `lohn` | [Lohnabrechnung](lohn.md) eines Monats: Stand je Mitarbeiter ohne Beträge, für die ganze Firma die [Lohnsteuer-Anmeldung](lohn-steueranmeldung.md#lohnsteuer-anmeldung) mit Frist, Stand und Gesamtbetrag und die Summe der offenen Lohnverbindlichkeiten von heute; eine Abgabe in Mein ELSTER kennt Haben nicht |
| `sv_meldungen` | [Beitragsnachweise und Meldungen](lohn-sv.md#sv-meldeportal) für Minijobs eines Monats oder Jahres mit Frist und dem Vermerk „im Portal abgegeben“, ohne Beträge und Formularfelder |
| `euer` | Einnahmen-Überschuss-Rechnung eines Jahres mit Monatswerten; mit `betrieb` (Name oder id, bei eingeschalteten [Betrieben](buchhaltung-betriebe-steuer.md#eür-je-betrieb)) die Zeilen dieses Betriebs ohne Monatswerte und, was ohne Zuordnung beim ersten Betrieb steht |
| `jahreserklaerung` | Stand von Umsatzsteuererklärung und Anlage EÜR mit Hinweisen, im Einzelunternehmen der Gewinn für die Einkommensteuer, mit mehreren Betrieben je Betrieb |
| `archiv_auftragsdokumente` | aus sevDesk, FastBill, MOCO, Lexware Office oder lokalen Paketen archivierte Angebote, Auftragsbestätigungen und Lieferscheine eines Jahres, filterbar nach Art und Nummer oder Kontakt, siehe [Umzug aus sevDesk](sevdesk-vorlagen.md#angebote-auftragsbestätigungen-und-lieferscheine), [Umzug aus FastBill](fastbill.md#angebote), [Umzug aus MOCO](moco.md) und [Umzug aus Lexware Office](lexoffice.md#angebote-auftragsbestätigungen-und-lieferscheine) |
| `archiv_auftragsdokument` | ein archiviertes Auftragsdokument mit Positionen und Dateien |
| `lexoffice_abgleich` | Umzug aus Lexware Office: Verbindung, letzter Abruf mit fehlgeschlagenen Belegen, je Jahr die Prüfungen, Summen, Steuerarten und die nachgerechnete Umsatzsteuer je Monat |
| `lexoffice_belege` | aus Lexware Office abgerufene Belege eines Jahres oder Monats mit Beträgen je Steuersatz, Steuerart und Zahlungen |
| `lexoffice_beleg` | ein Beleg aus Lexware Office mit allen Feldern, Dateien und der gespeicherten Antwort der API (ohne Steuernummern) |
| `lexoffice_konten` | Soll, Haben und Saldo je Konto aus dem archivierten DATEV-Buchungsstapel für ein Jahr oder einen Monat, mit Summen der Erträge und Aufwendungen |
| `lexoffice_buchungen` | einzelne DATEV-Buchungen eines Jahres oder Monats, filterbar nach Konto oder nach Buchungen ohne passenden Beleg |

Listen kommen in Seiten: `offene_posten`, `liquiditaet` (die Posten), `rechnungen`, `lieferscheine`, `belege`, `bankumsaetze_ohne_zuordnung`, `kontakte`, `artikel`, `kunden`, `lohn` (die Mitarbeiter), `sv_meldungen`, `archiv_auftragsdokumente`, `lexoffice_belege` und `lexoffice_buchungen` nehmen `limit` (Standard 50, höchstens 200) und `offset` wie die [REST-API](api-grundlagen.md) und nennen mit `total` die Zahl aller Treffer.

Beträge kommen in Euro, Datumsangaben als JJJJ-MM-TT. Steht ein Entwurf in fremder Währung, gelten Einzelpreis und Netto seiner Positionen in dieser, bei Angeboten auch die Summen.
