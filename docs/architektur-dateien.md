---
title: "Architektur: Dateiablage und Hintergrundarbeit"
description: >-
  Wo Haben Dateien ablegt, wie Uploads laufen und welche Arbeiten im Hintergrund nach Zeitplan oder im
  Anschluss an eine Anfrage passieren.
# Für Entwickler: nicht in der Suche der Website (entwicklung-befehle.md, „Navigation und Suche“)
search:
  exclude: true
---

# Dateien und Hintergrundarbeit

## Dateiablage

Belegdateien, Verträge der Dauerbelege, Unterlagen an Kontakt und Darlehen, Dateien aus Lexware Office, Archivexporte, Bescheide aus dem Postfach, zusätzliche Anhänge von Rechnungen und Angeboten samt Standardanhängen, Bilder der Artikel, Übermittlungsprotokolle vermerkter Voranmeldungen, Protokolle aus dem SV-Meldeportal, Ausgangsrechnungen zum Übernehmen (aus dem Postfach oder der REST-API) und die PDFs der erzeugten Dokumente (Rechnung, Angebot, Auftragsbestätigung, Lieferschein, Mahnung, Ratenzahlung, Lohnabrechnung) liegen im Dateisystem unter `DOCUMENTS_DIR` (Standard `data/belege`, im Container ein Volume), adressiert über ihren SHA-256: `<DOCUMENTS_DIR>/ab/abcdef…`. Daraus folgt:

- Dieselbe Datei wird nur einmal abgelegt; ein zweites Hochladen findet den vorhandenen Beleg.
- Beim Löschen eines Belegs oder Anhangs entfernt `removeFiles` (`server/datei-entfernen.ts`) die Datei erst nach dem Commit, wenn sie weiterhin ungenutzt ist.
- Vor jeder Löschung wartet `lockFileRemoval` auf beide Arten von Schreibern. Erzeugte PDFs und Anhänge sperren ihren Hash. Uploads und Importe halten mit `storeFile(bytes, tx)` bis zum Commit eine gemeinsame Sperre für beliebig viele Dateien.
- Geschrieben wird atomar über eine temporäre Datei und `rename`, mit Dateirechten 0640.
- Mit `STORAGE_ENCRYPTION_KEY` (#3434) verschlüsselt der Dateispeicher des GoBD-Kerns jede Datei im Format von `@speicherstadt/secrets` (`server/storage-verschluesselung.ts`) und legt sie unter `enc/<Schlüssel-ID>/` mit einem HMAC des Hashes als Namen ab; Teile unfertiger Uploads verschlüsselt `server/teil-upload-ablage.ts` mit ihrem Pfad als Zweck.

    Passt der Bestand nicht zum Schlüssel, endet `belegspeicher-start-cli.ts` vor dem Server mit 1; `haben dateien-umstellen` stellt ihn bei angehaltener App um. Der Test-Restore im Backup-Image bildet Namen, Klartext und GCM-Tag mit demselben Schlüssel über `openssl` nach (`deploy/backup/belegschluessel`); beim Einspielen bricht es ab, wenn keine Datei unter diesem Schlüssel liegt.
- Beim Lesen prüft Haben den Hash. Eine veränderte Datei fällt sofort auf („beschädigt“).
- Einmal am Tag prüft der Scheduler jede Datei, auf die ein Datensatz verweist, gestreamt und nacheinander (`modules/auswertungen/file-integrity.ts` über `pruefenAlle` des GoBD-Kerns); das Ergebnis steht in `file_checks`. Welche Spalten auf Dateien verweisen, steht einmal in `FILE_REFERENCES` (`server/db/file-in-use.ts`); `fileInUse` und die Vollprüfung lesen von dort, `deploy/backup/pruefen` hat eine Kopie, die `pruefen.test.ts` vergleicht.
- Mit `auflisten` aus dem GoBD-Kern zählt die Vollprüfung nach der Schonfrist verwaiste Dateien und temporäre Reste außerhalb von `DOCUMENTS_DIR/vorlagen`. Anzahl und Größe stehen getrennt von Integritätsbefunden in `file_checks`.
- [`haben dateien-aufraeumen --loeschen`](installation-backup.md#dokumentenspeicher-prüfen-und-aufräumen) gleicht vor jeder Löschung die Dateispalten mit dem installierten Schema ab. Bei regulären Dateien prüft der Befehl unter beiden Sperren erneut die Verweise.
- Den Dateityp erkennt Haben am Inhalt (PDF, JPEG, PNG, WebP, HEIC, XML), nicht an Endung oder Browserangabe.

Mehrere Dateien lädt der Browser einzeln hoch, Dateien über 32 MiB in Teilen (`lib/teil-upload-transfer.ts`, #1301). Die Middleware an jeder Server Function schickt sie vorab an `/api/hochladen`; im Formular stehen nur Verweise.

Beim Teilen-Menü übernimmt der Service Worker denselben Weg (`share-worker.ts`, gebaut als `/sw.js`), bevor die Anfrage das Gerät verlässt. Geweckt wird er nur für dieses Teilen, über statische Routen (`addRoutes`, Chromium); ohne sie hat er keinen `fetch`-Handler, und das Teilen geht in einer Anfrage.

Der Server prüft die Teile und vor der Verarbeitung Größe und SHA-256 der vollständigen Datei. Ohne Schlüssel liest er sie dafür gestreamt von der Platte, mit `STORAGE_ENCRYPTION_KEY` liegt sie dabei ganz entschlüsselt im Speicher (`server/teil-upload-ablage.ts`).

Die Server Function bekommt alle Dateien eines Formulars in einem Aufruf, damit zusammengehörige Importdateien gemeinsam verarbeitet werden. Unfertige Uploads liegen unter `<DOCUMENTS_DIR>/teil-uploads/<id>`; der stündliche Scheduler entfernt sie nach 24 Stunden ohne neuen Teil (`upload_cleanup`).

Verweise löst die Middleware nur für Konten mit Inhaberrecht auf, die allein Uploads anlegen. Kommt nur eine Datei als Verweis, setzt sie sie als `File` ein. Bei mehreren, auch in verschiedenen Feldern, nimmt die Funktion jede über `formDateien` (`server/teil-upload.ts`), nicht über `get` oder `getAll`.

Mit `STORAGE_ENCRYPTION_KEY` entschlüsselt die Middleware jede Datei nur zur Prüfung und verwirft sie; die Funktion entschlüsselt sie beim Lesen erneut. Liest sie eine nach der anderen und behält sie nicht, liegt höchstens eine zugleich entschlüsselt im Speicher (#3452).

„Ins Archiv legen“ liest einzeln hochgeladene Originale nacheinander und behält für die gemeinsame Prüfung deren Buchungsdaten statt sämtlicher Originalbytes im Arbeitsspeicher; beim Ablegen liest es jedes Original erneut. Aus DATEV-ZIPs entpackte Einträge bleiben dagegen bis zur Übernahme im Speicher. Vor der Übernahme ins Archiv wird der Hash erneut verglichen; die gemeinsame Transaktion und das Entpack-Budget bleiben erhalten.

Erzeugte Dokumente:

- `storeGeneratedPdf` (`server/erzeugtes-pdf.ts`) legt das PDF ab, bevor die Zeile geschrieben wird; die Zeile trägt nur den SHA-256 (`pdf_sha256`, bei `payslips` `sha256`), `pdf` bleibt leer. Scheitert die Ablage, wird nichts festgeschrieben und keine Nummer vergeben.
- Ältere Zeilen behalten das PDF in `pdf`: Festgeschriebene und nur anhängbare Zeilen lassen sich nicht ändern. Gelesen wird deshalb überall mit `generatedPdf`, aus der Spalte, sonst aus dem Speicher.
- In `FILE_REFERENCES` nennt `inlineColumn` die Spalte. Ist sie gefüllt, gehört zum SHA-256 keine Datei; die Zeile zählt dann weder als Nutzung noch für Vollprüfung und Test-Restore.
- Der Hash steht im Siegel (`invoices`, `quotes`, `payslips`) und im Audit-Log. Bei den nur anhängbaren Tabellen (`dunnings`, `order_confirmations`, `delivery_notes`) vergleicht „Kette prüfen“ `pdf_sha256` mit dem ersten Eintrag und meldet auch ein nachträglich in `pdf` gelegtes PDF.

Erzeugte Binärdateien gehören in den Dokumentenspeicher, Text bleibt in der Datenbank (Rechnungs-XML, SEPA-Dateien, ELSTER-Anfragen und -Antworten, Belegvorlagen). Ausnahmen in der Datenbank (`bytea`):

- das ERiC-Protokoll, weil es erst nach der Abgabe entsteht: Scheiterte dann die Ablage, wäre die Erklärung beim Finanzamt, ihr Nachweis aber nicht gespeichert;
- Logo, Briefpapier und eigene Schriften, weil sie Einstellungen sind.

Datenbank und Belegverzeichnis gehören beide ins Backup (Backup-Container aus `deploy/backup`): Ohne das Belegverzeichnis fehlen die PDFs aller seit der Ablage im Speicher festgeschriebenen Dokumente.

## Hintergrundarbeit

Haben hat keine Job-Queue. Ein Nitro-Plugin (`server/plugins/scheduler.ts`) startet einen Timer: 30 Sekunden nach dem Start und danach stündlich ruft `runScheduledJobs` (`server/scheduler.ts`) die fälligen Läufe der Module auf. `HABEN_SCHEDULER=off` schaltet ihn ab.

Jeder Lauf dieses Timers und der geplante Versand melden Erfolg oder Scheitern an die [Metriken für Prometheus](installation-ueberwachung.md), die übrigen Läufe im eigenen Timer nicht. Alle schreiben mit einem eigenen Akteur ins Audit-Log. Verpasste Termine holen die Läufe nach; eindeutige Indizes und Zeilensperren verhindern Doppelte. Einzelheiten stehen im Kopf der jeweiligen Datei.

| Lauf | Takt | Akteur |
| --- | --- | --- |
| Wiederkehrende Rechnungen (`rechnungen/recurring-run.ts`) | stündlich | `system:wiederkehrend` |
| Dauerbelege als Beleg „Zu prüfen“ (`belege/dauerbelege-lauf.ts`), gebucht wird nichts | stündlich | `system:dauerbelege` |
| Kontoabruf über Enable Banking, FinTS und Vivid (`bank/bank-sync.ts`, `fints-abruf.ts`, `vivid-abruf.ts`); verlangt FinTS eine TAN, wartet die Verbindung | je Verbindung höchstens alle 20 Stunden, auch nach einem Fehler (PSD2 erlaubt nur wenige Zugriffe ohne den Nutzer) | `system:bankabruf` |
| Eindeutige Zahlungseingänge auf ihre Ausgangsrechnung buchen (`bank/auto-zuordnung.ts`), nur für Konten mit eingeschalteter [Automatik](bank-automatik.md#eindeutige-zahlungseingänge-automatisch-zuordnen), über denselben Weg wie „Bestätigen“ | stündlich sowie nach einem Abruf oder Import mit neuen Umsätzen, nicht nach einer Lieferung über die REST-API | `system:bank-zuordnung` |
| Eindeutige Rücklastschriften buchen (`bank/auto-ruecklastschrift.ts`), an denselben [Bankkonten](bank-lastschriften.md#rücklastschrift-automatisch-zuordnen), über denselben Weg wie „Rechnung wieder öffnen“ | stündlich sowie nach einem Abruf oder Import mit neuen Umsätzen, nicht nach einer Lieferung über die REST-API | `system:bank-zuordnung` |
| Umbuchungen zwischen eigenen Konten als Geldtransit buchen (`bank/auto-geldtransit.ts`), nur wenn beide Konten den [Haken](bank-automatik.md#umbuchungen-automatisch-zuordnen) haben, über denselben Weg wie „Beide Seiten als Geldtransit buchen“ | stündlich sowie nach einem Abruf oder Import mit neuen Umsätzen, nicht nach einer Lieferung über die REST-API | `system:bank-zuordnung` |
| PayPal-Gebühren auf die Nebenkosten des Geldverkehrs buchen (`bank/auto-gebuehren.ts`), nur für PayPal-Konten mit eingeschalteter [Automatik](bank-paypal.md#paypal-gebühren-automatisch-buchen) | stündlich sowie nach einem Abruf oder Import mit neuen Umsätzen | `system:bank-zuordnung` |
| Umrechnungskurse des BMF, Umrechnung offener Belege und Entwürfe, danach Buchen der wartenden Belege | stündlich | `system:kurse` |
| Bestätigung der USt-IdNrn. beim BZSt (`runDueUstIdPruefung`) | höchstens einmal am Tag | `system:ustid` |
| Umbuchungen geparkter Steuer auf ihren Tag (`umsatzsteuer/freigabe-faellig.ts`) | stündlich | `system:freigaben` |
| Basiszinssatz der Bundesbank (`rechnungen/base-rate-job.ts`), nur mit „Basiszinssatz automatisch abrufen“ | höchstens einmal am Tag, bis das neue Halbjahr bestätigt ist | `system:basiszins` |
| ELSTER-Postfach (nur mit ERiC), Belege per E-Mail (IMAP oder Microsoft Graph), Erinnerungen an Fristen, Finanzberichte der App-Stores | stündlich | je Lauf |
| Zustellberichte im Posteingang suchen (`mail/bounces.ts`), nur mit [eingeschalteter Meldung](einrichtung-email.md#unzustellbare-e-mails) | stündlich | `system:zustellberichte` |
| Momentaufnahme der Liquiditätsvorschau (`liquiditaet/momentaufnahmen.ts`) | einmal je Woche, ab Montag; Löschen nach zwei Jahren stündlich | `system:liquiditaet` |
| Textebene der PDFs für die Suche (`runDueTextebene`) | stündlich, höchstens 500 Dateien oder zehn Minuten | `system:textebene` |
| Prüfung aller Dateien (`runDueFileCheck`), danach die Mail mit dem Prüfwert | täglich ab [`FILE_CHECK_TIME`](installation-konfiguration.md#umgebungsvariablen) oder alle 24 Stunden, Mail wöchentlich, mit eigener Sperre neben den übrigen Läufen | – |
| Geplanter Versand (`rechnungen/scheduled-mail-run.ts`): fällige E-Mails senden, überholte Einträge schließen. Wer sendet, übernimmt den Eintrag vorher in eigener Transaktion | im eigenen Timer, eine Minute nach dem Ende des vorigen Laufs | `system:geplanter-versand` |
| Webhooks (`webhooks/zustellen.ts`): fällige Zustellungen und Abgleich für `rechnung.bezahlt`, `rechnung.zahlung` und `beleg.bezahlt`, im eigenen Timer; Zustellungen zusätzlich 300 ms nach jeder Meldung. Das Löschen der Zustellungen nach 30 Tagen läuft stündlich mit | alle 15 Sekunden | `system:webhooks` |
| Wiederholung der KI-Auslesung (`startRetries` in `belege/extraction-queue.ts`): fällige Versuche nach einem vorübergehenden Fehler hinten in die Warteschlange, im eigenen Timer | jede Minute, kein zweiter Takt, solange einer läuft | `system:auslesung` |

Außerhalb des Timers laufen als Promise im Serverprozess:

- **Tags aus sevDesk:** einmal nach dem Start (`archiv/sevdesk-tags.ts`, Akteur `system:sevdesk-tags`), wenn der letzte Umzug seine Tags noch nicht an die Kontakte gebracht hat.
- **KI-Auslesung von Belegen:** eine Warteschlange (`belege/extraction-queue.ts`) mit genau einem Anbieter, den `extraction-config.ts` aus der Umgebung oder den Einstellungen wählt; kein Ausweichen auf einen zweiten. Beide Anbieter liefern dasselbe Zod-Schema mit Beträgen als Dezimaltext.

    Ins Log kommen nur Fehlercode, Anbieter und Modell, nie Beleginhalt, Antwort oder Schlüssel. Nach einem Neustart reiht `resumeExtractionQueue` laufende Belege wieder ein. Nach einem vorübergehenden Fehler steht der nächste Versuch am Beleg (`extraction_retry_at`, [Belege](belege-ki.md#warteschlange-und-grenzen)).
- **Abruf aus Lexware Office:** mit `AbortController`, Fortschritt in `lexoffice_imports`; ein Lauf ohne Fortschritt seit drei Minuten gilt als hängengeblieben, ein neuer setzt fort.
