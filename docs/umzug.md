---
title: "Umzug nach Haben: Bestand übernehmen"
description: >-
  Ablauf für jeden Umzug nach Haben: welche Programme gehen, die Schritte des Imports und die Checkliste,
  bevor du die alte Buchhaltung kündigst.
---

# Umzug nach Haben

Haben übernimmt deinen Bestand aus der bisherigen Buchhaltung, damit du das Abo kündigen kannst; der Abgleich je Jahr zeigt vorher, ob alles da ist.

Der Umzug läuft unter **Einstellungen › Import**: Wähle unter **Bisherige Buchhaltung** dein Programm und klicke **Import starten**. Die Schritte stehen auf einer eigenen Seite; **Einstellungen › Import** über dem Titel führt zurück.

| Bisherige Buchhaltung | Weg | Seite |
| --- | --- | --- |
| Lexware Office (vormals Lexoffice) | Public API, Skript über die Web-Oberfläche oder nur Exporte | [Umzug aus Lexware Office](lexoffice.md) |
| sevDesk | REST-API, ohne sie ein Skript im Browser, oder Export „Buchungsdaten & Belegbilder“ | [Umzug aus sevDesk](sevdesk.md) |
| FastBill | API, dazu zwei Skripte im Browser | [Umzug aus FastBill](fastbill.md) |
| MOCO | API, nur Rechnungen, Angebote, Kontakte, Zeiten und wiederkehrende Zusatzleistungen | [Umzug aus MOCO](moco.md) |
| BuchhaltungsButler | Exportdateien mit Testlauf | [Umzug aus BuchhaltungsButler](buchhaltungsbutler.md) |
| Accountable | DATEV-Export mit Originaldokumenten | [Umzug aus Accountable](accountable.md) |
| WISO EÜR & Kasse | Buchungs-CSV, Listen per CSV-Import | [Umzug aus WISO](wiso.md) |
| Papierkram | Jahres-ZIP (CSV, PDFs; optional Zeiten, Artikel, Kontoumsätze) oder API (Kontakte, Belege, Angebote, Kontoumsätze) | [Umzug aus Papierkram](papierkram.md) |
| eigener Exportadapter | geprüftes JSON-Paket über die Betreiber-CLI | [Belegimport](belegimport.md) |

<img src="screenshot-archiv.png" alt="Einstellungen › Import mit dem CSV-Import und dem Start des Umzugs" width="900">

## Worum es geht

Nach der Kündigung kommst du nicht mehr an Rechnungen, Belege und Buchungen in der alten Buchhaltung. Das Finanzamt kann aber noch Jahre später danach fragen ([§ 147 AO](https://www.gesetze-im-internet.de/ao_1977/__147.html)).

Haben holt deshalb alles, was die Schnittstelle oder der Export hergibt, legt die Exporte unverändert daneben und zeigt je Geschäftsjahr, ob etwas fehlt. Was einmal im Archiv ist, lässt sich nicht mehr ändern oder löschen. Den Status eines Belegs zeigt seine Seite auf Deutsch; gespeicherte Daten und Exporte ändert das nicht.

Bei Belegen, Auftragsdokumenten und DATEV-Buchungen stehen die Filter und das gewählte Jahr in der Adresse. Ohne Jahreswahl öffnet Haben das jüngste Archivjahr. Gibt es keine Treffer, öffnet **Filter zurücksetzen** die ungefilterte Liste desselben Jahres.

Der Altbestand bleibt von deiner laufenden Buchhaltung getrennt: Er fließt nicht in Bankabgleich, Voranmeldung und Auswertungen von Haben ein. Die einzige Ausnahme sind offene Posten, die du in [Schritt 3](umzug-offene-posten.md#schritt-3-offene-posten-übernehmen) ausdrücklich übernimmst.

> [!WARNING]
> Kündige erst, wenn der Abgleich für jedes Jahr aufgeht. Wie weit der Abruf je Programm gegen echte Konten geprüft ist, steht auf der Seite des Programms.

> [!NOTE]
> Stimme den Umzug mit deiner Steuerberatung ab, besonders die Saldenvorträge zum Jahreswechsel und die Frage, welche Unterlagen du in welcher Form aufbewahren musst.

## Die Schritte

Die Seite nach **Import starten** führt Schritt für Schritt: Oben stehen alle Schritte, darunter der aktuelle, mit **Zurück** und **Weiter** gehst du durch; ein Klick auf einen Schritt oben springt direkt dorthin.

Der Schritt steht in der Adresse: Neu laden bleibt dort, Zurück im Browser geht zum vorigen Schritt. Bei einem Weg ohne API fallen Schritt 1 und 2 weg oder werden zum Hochladen des Exports.

1. **Verbindung:** Zugang zum alten Programm eintragen.
2. **Abruf:** Kontakte, Rechnungen und Belege holen.
3. **Offene Posten** zum Stichtag übernehmen.
4. **Exporte ablegen:** DATEV-Stapel, Export für die Betriebsprüfung, ELSTER-Protokolle, Kontoauszüge.
5. **Abgleich je Jahr** prüfen.

Bei sevDesk steht nach den offenen Posten noch ein Schritt für die [Anlagen](sevdesk-anlagen.md#schritt-4-anlagen-übernehmen); Exporte und Abgleich sind dort Schritt 5 und 6.

## Wobei brauchst du Hilfe?

<div class="grid cards" markdown>

- :material-map-outline: **[Umzug planen](umzug-planen.md)**

    Zeitpunkt, Bank, Voraussetzungen.

- :material-rocket-launch-outline: **[Verbinden und abrufen](umzug-abruf.md)**

    Schritt 1 und 2, fehlende Dateien, Zeiten.

- :material-receipt-text-outline: **[Offene Posten](umzug-offene-posten.md)**

    Schritt 3: Stichtag und Übernehmen.

- :material-book-edit-outline: **[Wie gebucht wird](umzug-buchung.md)**

    Saldenvortrag und Vorsteuer.

- :material-file-document-edit-outline: **[Exporte ablegen](umzug-exporte.md)**

    Schritt 4: DATEV-Stapel und Archiv.

- :material-shield-check-outline: **[Abgleich je Jahr](umzug-abgleich.md)**

    Schritt 5: ist alles da?

- :material-code-tags: **[Skripte im Browser](umzug-skripte.md)**

    Was die Schnittstelle nicht hergibt.

- :material-domain: **[GmbH und UG](umzug-gmbh.md)**

    Abschluss und Eröffnung aus dem Stapel.

</div>

## Vor der Kündigung

- [ ] Abruf bzw. Import ist fertig, die Liste der fehlgeschlagenen Belege ist leer
- [ ] Jeder Beleg hat eine Datei oder ist geprüft als ohne Datei bestätigt
- [ ] Für jedes Geschäftsjahr: DATEV-Buchungsstapel, Export für die Betriebsprüfung, ELSTER-Protokolle und Kontoauszüge abgelegt, jeweils mit Jahr
- [ ] Einnahmen, Ausgaben, Umsatz- und Vorsteuer je Jahr mit dem alten Programm verglichen
- [ ] Umsatzsteuer je Monat mit den übermittelten Voranmeldungen verglichen
- [ ] Offene Posten übernommen oder die Gründe geklärt
- [ ] Nächste Rechnungsnummer in Haben gesetzt
- [ ] Jahresexport für jedes übernommene Jahr heruntergeladen und die Prüfsummen geprüft
- [ ] Backup von Datenbank und Belegdateien läuft ([Backup und Updates](installation-backup.md))
- [ ] Zugang in Haben entfernt und beim Anbieter widerrufen

Was je Programm dazukommt, steht auf seiner Seite unter „Vor der Kündigung“.
