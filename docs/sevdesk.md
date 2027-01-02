---
title: "Umzug aus sevDesk mit Abgleich je Jahr"
description: >-
  Von sevDesk zu Haben wechseln: Voraussetzungen, die zwei Wege mit und ohne REST-API, offene Posten, Exporte
  und die Checkliste vor der Kündigung.
---

# Umzug aus sevDesk

Haben übernimmt deinen Bestand aus sevDesk über die REST-API oder, ohne API, aus einer Sicherung aus der Web-Oberfläche und dem DATEV-Export.

Den Ablauf, der für jeden Umzug gilt (Stichtag, offene Posten, Exporte, Abgleich je Jahr, Checkliste), beschreibt [Umzug nach Haben](umzug.md); hier steht, was bei sevDesk anders ist.

Unter **Einstellungen › Import** wählst du unter **Bisherige Buchhaltung** „sevDesk“ und klickst **Import starten**.

Der erste Schritt fragt, ob du einen API-Token hast: Mit Token (oder wenn du es nicht weißt) folgen Verbindung, Abruf und DATEV-Export; mit „Nein“ folgen die [Sicherung aus der Web-Oberfläche](sevdesk-ohne-api.md#sicherung-aus-der-web-oberfläche) und der DATEV-Export. Auf beiden Wegen folgt nach den offenen Posten [Schritt 4](sevdesk-anlagen.md#schritt-4-anlagen-übernehmen) für die Anlagen.

> [!WARNING]
> Der Abruf ist gegen die öffentliche OpenAPI-Beschreibung von sevDesk gebaut, mit nachgestellten Antworten getestet und in Teilen an echten Konten der Buchhaltungsversionen 1.0 und 2.0 geprüft; ein vollständiger Umzug wurde noch nicht getestet. Prüfe nach dem Abruf den Punkt „Jeder Beleg hat eine Datei“ und kündige erst, wenn der Abgleich für jedes Jahr aufgeht.

## Voraussetzungen

- Einen **API-Token** von sevDesk: unter **Erweiterungen › Integrationen** im Bereich „API-Token für Integrationen“ (je nach Tarif unter **Erweiterungen › API**) **Einblenden** und mit deinem Passwort bestätigen ([sevDesk-Hilfe](https://hilfe.sevdesk.de/de/articles/9374740-wo-finde-ich-meinen-api-token-in-sevdesk)).

    Die REST-API gehört laut sevDesk erst ab dem Tarif **Buchhaltung Pro** dazu ([Preisseite](https://sevdesk.de/preise/), [sevDesk-Hilfe zur API](https://hilfe.sevdesk.de/de/articles/9374668-sevdesk-api), Stand November 2026).
- Der Server braucht Zugriff auf `https://my.sevdesk.de`, für den DATEV-Export über die API auch auf den Dateispeicher von sevDesk bei AWS S3 (`*.s3.amazonaws.com` bzw. `*.s3.<region>.amazonaws.com`).

> [!IMPORTANT]
> Mit dem API-Token lassen sich die Daten deines sevDesk-Kontos lesen und ändern. Entferne ihn nach dem Umzug mit **Token entfernen**; das löscht ihn nur in Haben, nicht in sevDesk.

## Wobei brauchst du Hilfe?

<div class="grid cards" markdown>

- :material-code-tags: **[Ohne REST-API](sevdesk-ohne-api.md)**

    Sicherung im Browser oder nur Export.

- :material-domain: **[Kontakte und Abruf](sevdesk-kontakte.md)**

    Schritt 1 und 2, Artikel, Kontaktdaten.

- :material-receipt-text-outline: **[Belege im Archiv](sevdesk-abbildung.md)**

    Kategorien und Steuerarten.

- :material-bank-outline: **[Zahlungen und Bank](sevdesk-zahlungen.md)**

    Zahlungsstand, Storno, Anfangsbestand.

- :material-file-document-edit-outline: **[Tags, Dateien und Texte](sevdesk-weiteres.md)**

    Notizen, Textbausteine, E-Mails.

- :material-book-edit-outline: **[Vorlagen und Aufträge](sevdesk-vorlagen.md)**

    Wiederkehrendes, Voranmeldungen.

- :material-chart-box-outline: **[Anlagen](sevdesk-anlagen.md)**

    Schritt 4: Restbuchwerte übernehmen.

</div>

## Schritt 3, 5 und 6

Offene Posten, Exporte und Abgleich laufen wie beim Umzug aus jedem Programm ([offene Posten](umzug-offene-posten.md#schritt-3-offene-posten-übernehmen), [Exporte](umzug-exporte.md#schritt-4-exporte-ablegen), [Abgleich je Jahr](umzug-abgleich.md#schritt-5-abgleich-je-jahr)). Bei sevDesk:

- **DATEV-Export über die API:** Mit Token holt Haben den Export eines Geschäftsjahres direkt in der Karte **DATEV-Export übernehmen** („Aus sevDesk holen und prüfen“).

    Dafür legt Haben in sevDesk einen Exportauftrag an, das Einzige, was es dort anlegt; festgeschrieben wird nichts. Lehnt sevDesk ab, etwa weil der Beginn des Wirtschaftsjahres fehlt, lade den Export von Hand hoch.
- **GoBD-Export:** den Export für die Betriebsprüfung aus sevDesk legst du als „IDEA-Export“ ab.
- **Stapel der Kanzlei:** Hat die Steuerberatung deine Buchungen in DATEV festgeschrieben, kannst du für ein Jahr ihre Stapel statt des Exports aus sevDesk ablegen ([Ein Jahr aus der Kanzlei](umzug-exporte.md#datev-buchungsstapel)). Lege für ein Jahr nur eines von beiden ab.
- **Belegnummern:** sevDesk kürzt sie im DATEV-Export und schreibt in Zahlungszeilen oft eine interne Kennung; der Abgleich berücksichtigt beides.

## Vor der Kündigung

Zur [gemeinsamen Checkliste](umzug.md#vor-der-kündigung):

- [ ] Kein Buchungskonto einer Gutschrift ist unklar (sonst erneut abrufen oder die Kontoart festlegen)
- [ ] Alle Auftragsdokumente vorhanden, fehlende Original-PDFs ergänzt
- [ ] Wiederkehrende Rechnungen und Dauerbelege geprüft und aktiviert bzw. fortgesetzt, in sevDesk deaktiviert
- [ ] Anfangsbestand der Bankkonten bestätigt oder festgelegt
- [ ] ELSTER-Protokolle nur für Zeiträume ohne [übermittelte Voranmeldung](sevdesk-vorlagen.md#übermittelte-voranmeldungen) abgelegt
- [ ] API-Token in Haben entfernt
