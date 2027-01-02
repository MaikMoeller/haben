---
title: "Architektur: Ablauf einer Anfrage und Buchung"
description: >-
  Firmendaten und Steuerstatus, Datenmodell und Anmeldung im Überblick und der Weg vom Festschreiben bis ins
  Hauptbuch mit Transaktionen.
# Für Entwickler: nicht in der Suche der Website (entwicklung-befehle.md, „Navigation und Suche“)
search:
  exclude: true
---

# Daten und Abläufe

## Firmendaten und Steuerstatus

`saveCompany` setzt bei jeder bewussten Speicherung `company.firmendaten_gespeichert_at` auf die Datenbankzeit. Verwaltungsupdates lassen den Wert stehen. Die technische Erstanlage ohne Bestätigung zählt erst, wenn die Firma schon vor der Einrichtung unter der Vorgabe gebucht, festgeschrieben oder gemeldet hat. Nur beim Übernehmen alter Protokolleinträge ohne diese Spalte dienen Akteur und leerer Name zum Erkennen der Vorgabe.

Der Trigger auf `company` hält den ersten Stand und jeden Wechsel in `kleinunternehmer_changes` fest. Eine Berichtigung hängt er mit dem angegebenen Tag an. `kleinunternehmerStand` liest die Zeilen in Kettenfolge.

Hat die Firma die Vorgabe vor der Einrichtung nie genutzt, zählt eine unbestätigte Neuanlage nach dem Löschen (`reset`) nur für die strengere Sperre der Datenbank. Was im betroffenen Zeitraum festgehalten ist, prüfen App und Trigger mit `haben_regelbesteuerung_festgehalten`.

## Datenmodell

<a id="stammdaten"></a><a id="rechnungen-und-belege"></a><a id="buchhaltung-bank-und-umsatzsteuer"></a><a id="lohn"></a><a id="archiv-und-umzug"></a><a id="protokoll-und-anmeldung"></a>Alle Tabellen mit Zweck und Schutz stehen unter [Datenmodell](architektur-datenmodell.md).

## Anmeldung

<a id="sso-modus"></a>Rollen, Passwort, Passkeys und der SSO-Modus stehen unter [Anmeldung](architektur-anmeldung.md) und [SSO-Modus](architektur-sso.md).

## Ablauf einer Anfrage

### Rechnung festschreiben

1. Die Seite ruft die Server Function `finalizeInvoiceDraft` auf. `authMiddleware` prüft die Sitzung.
2. `finalizeInvoice` in `server/modules/rechnungen/invoice-finalize.ts` öffnet eine Transaktion mit `withActor`.
3. In dieser Transaktion:
    - Entwurf mit `SELECT … FOR UPDATE` sperren,
    - Firmendaten, Kunde, Positionen, Beträge, umsatzsteuerliche Behandlung und Pflichtfelder des E-Rechnungsformats prüfen (`finalizeIssues`, dieselbe Prüfung wie in der Oberfläche),
    - den Nummernkreis sperren und die nächste Nummer nur lesen (`peekNumber`, Advisory Lock je Kreis: Jahr, durchlaufend oder je Kunde),
    - bei einer Korrektur die Steuer aus dem Gesamtstand neu rechnen (`correctionRecalculation`, #2079),
    - PDF und XML erzeugen, bei Leistungseinträgen dazu den Stundennachweis, das PDF im Dokumentenspeicher ablegen (`storeGeneratedPdf`, siehe [Dateiablage](architektur-dateien.md#dateiablage)); bis hierhin ist nichts mit Audit-Eintrag geschrieben, die Hash-Kette also frei,
    - Zähler auf die Nummer setzen (`takeNumber`, ab hier ist die Kette gesperrt), Anhänge speichern, Rechnung mit Summen, SHA-256 des PDF, XML und `locked_at` auf `final` setzen,
    - über `ledger.post` buchen und festschreiben; der Trigger prüft Soll = Haben.
4. Schlägt ein Schritt fehl, wird alles zurückgerollt. Die Nummer ist dann nicht verbraucht; der Nummernkreis bleibt lückenlos. Ein schon abgelegtes PDF bleibt ohne Verweis im Speicher liegen.

Daneben:

- **PDF in der Transaktion:** Die eingebauten Layouts setzt ein eigener Prozess (`satz.ts`), auf den das Festschreiben wartet, damit es keine festgeschriebene Rechnung ohne PDF gibt. Endet er vorzeitig, bleibt der Entwurf mit einer Meldung stehen.
- **Eigenes Layout:** Der Render-Prozess der Vorschau (`withCustomLayout`) setzt es ebenfalls in der Transaktion; sein Zeitlimit von 5 Sekunden und seine Speichergrenze von 1 GB gelten je Auftrag. Erreicht er die Speichergrenze in einem schon benutzten Prozess, läuft er einmal in einem neuen, mit neuem Zeitlimit.
- **Storno:** `cancelInvoice` legt den Storno-Entwurf in derselben Transaktion an und schreibt ihn fest: erst das Original sperren, dann den Nummernkreis; weil der Entwurf schon einen Audit-Eintrag schreibt, entsteht sein PDF bei gesperrter Kette.
- **Angebote:** `finalizeQuote` nummeriert sie nach demselben Muster (eigener Kreis).
- **Nummer nach einem Audit-Eintrag:** Wer schon etwas mit Audit-Eintrag geschrieben hat und danach eine Nummer braucht, sperrt den Kreis vorher (`lockNumbering`).

Die Reihenfolge der Sperren steht unter [Hauptbuch und Transaktionen](#hauptbuch-und-transaktionen).

### Hauptbuch und Transaktionen

- **Ein Schreiber.** Ins Journal schreibt nur `post(tx, books, posting)` in `server/modules/buchhaltung/ledger.ts`: Buchung anlegen, Zeilen anlegen, sperren. Die Stellen, die buchen (Rechnungen, Belege, Bank, Kasse, Pauschalen, Anlagen, offene Posten aus Lexware Office, Ausschüttungen, Lohnabrechnungen, manuelle Buchungen und Eröffnungen), rufen nur noch `post` auf. Ein Test (`hauptbuch.test.ts`) schlägt fehl, sobald eine andere Datei `journal_entries` oder `journal_lines` beschreibt.
- **Ein Schreiber der Zahlungsnebenbücher.** Bankzuordnungen, Kassenzeilen und Ausbuchungen einschließlich Gegenzeilen speichert nur `bank/settlement-store.ts`; ein Quelltest schützt diese Grenze. Er synchronisiert die Umsatzsteuer neuer Anzahlungen zwingend beim Schreiben. Die Festschreibung der Rechnung verwendet dieselbe Funktion `withAdvanceVatChange`: Unter Sperre des Anzahlungsoriginals wird derselbe Nebenbuchplan vor und nach der Änderung berechnet und nur die Differenz gebucht.

    Aus Journal-Kontonummern rechnet Haben außer bei der Ausnahme unten nur bei Rechnungen mit Verrechnung zurück (Begründung an `withAdvanceVatChange`). Schreibende Rechnungslader verwenden `lockInvoice`, damit Original und betroffene Anzahlungen schon vor dem ersten Audit-Schreiben gesperrt sind. Auswertungen laden nur Anzahlungen mit Ereignissen im Zieljahr; Jahresverfahren und Korrekturketten werden innerhalb eines Leseaufrufs zwischengespeichert.
- **Ausnahme für frühere Buchungen mit Gesamtrabatt.** Auf welchen Kostenstellen ein Beleg mit Gesamtrabatt steht, der noch vor #3966 gebucht wurde, sagt nur seine Buchung. `kettenErloese` liest sie dafür aus dem Journal.
- **Firmendaten in der Transaktion.** `openBooks(tx)` liest Kontenrahmen, Versteuerung und Kleinunternehmer in der buchenden Transaktion, die Buchungszeilen werden danach berechnet.

    Nach dem Einfügen hält die Transaktion die Sperre der Hash-Kette; `post` liest die Firmendaten dann noch einmal und lehnt ab, wenn sie sich dazwischen geändert haben. Die Datenbank prüft zusätzlich den Kontenrahmen jeder Buchung und lehnt Buchungen ab, die beim Commit nicht festgeschrieben sind (`0065_hauptbuch_sperren.sql`).
- **Ein Kontenrahmen je Jahr.** `post` lehnt eine Buchung ab, wenn im Jahr ihres Datums schon in einem anderen Kontenrahmen gebucht ist. Umstellen geht nur zum Jahreswechsel; danach würde eine Buchung ins Vorjahr (Aufheben einer Zuordnung, rückdatierte Rechnung) sonst Kontonummern des neuen Rahmens zwischen die des alten stellen.

    Eine Gegenbuchung, die die Zeilen einer Buchung aus dem alten Rahmen umdreht (Storno einer Bareinnahme, Aufheben einer Ausbuchung aus dem Vorjahr nach dem Wechsel), bucht mit den Konten derselben Rolle im neuen Rahmen (`reverseLinesIn`, `kontoImKontenrahmen` in `packages/core`); ohne eindeutige Entsprechung lehnt Haben sie ab. Die Datenbank kann das nicht prüfen, sie kennt nur den Kontenrahmen der Firmendaten.
- **Nur Jahre von 2000 bis 2100.** `post` lehnt andere Tage ab, außer für das Aufheben einer Buchung, die ältere Versionen dort annahmen (`reversesId`, `zurAltbuchung`). Den Tag, an dem Storno und Korrektur einer solchen Rechnung zählen, bestimmt `rechnungen/altbuchung.ts` für Buchung, Voranmeldung, ZM, offene Posten und Vorschau; die Umbuchungen des Anzahlungsplans verlegt `altbuchung-plan.ts`.
- **Konten nach dem Buchungsjahr.** DATEV gibt SKR03 und SKR04 je Jahr heraus. Die Module kontieren mit den Konten der neuesten Ausgabe; `post` setzt für das Jahr des Buchungsdatums das Konto ein, das damals galt (`zeilenFuersJournal` und `KONTENAENDERUNGEN` in `packages/core/src/kontenaenderungen.ts`).

    Eine Gegenbuchung im Jahr ihrer Ursprungsbuchung spiegelt deren Konten, in einem anderen Jahr gilt dessen Konto; Konten, die der Nutzer oder eine Datei vorgibt, bleiben. Auswertungen lesen ein früheres Konto als sein heutiges. Hintergrund: [Entscheidung: Kontenrahmen je Jahr und frühere Konten](adr/kontenrahmen-ausgaben.md).
- **Transaktion ausdrücklich weitergeben.** Lesefunktionen nehmen eine Verbindung an (`q: Db | Tx = db`, etwa `loadCompany(tx)`, `getInvoice(id, tx)`, `finalizeIssues(id, tx)`), Schreibfunktionen gibt es auch ohne eigene Transaktion (`insertDraft(tx, …)`). `withActor` öffnet immer eine neue Transaktion und tritt keiner offenen bei.

    Ein stilles Beitreten hätte die ELSTER-Sendesperre geändert: `underSendLock` im ELSTER-Gateway hält eine Transaktion nur für die Sperre, protokolliert wird bewusst auf anderen Verbindungen, damit ein späterer Fehler das Protokoll einer Echtübermittlung nicht zurückrollt.
- **Nie auf eine zweite Verbindung warten, wenn viele es zugleich tun können.** Der Pool hat zehn; hält jede ein Aufruf, der noch eine braucht, warten alle für immer. Wer in einer Transaktion liest, gibt deshalb `tx` weiter.

    Die Sendesperre (`mitSendesperre`: Senden, Vermerken und Klären bei ELSTER; `mitVersandsperre`: Rechnungen und Mahnungen per Mail über die REST-API) belegt neben der Arbeit eine eigene Verbindung; `sperrPlaetze` (`server/db/sperr-platz.ts`) lässt von beiden höchstens je drei zugleich zu.
- **Ein Anwendungsfall, eine Transaktion.** Storno (Entwurf und Festschreiben) und Angebot zu Rechnung (Entwurf und Verknüpfung) laufen in einer Transaktion. Die Abschlagsrechnungen einer Schlussrechnung prüft Haben in der Transaktion, die den Entwurf speichert. Firmendaten speichert `saveCompany` in `auswertungen/settings-guard.ts` mit Prüfung der Sperren in derselben Transaktion; die Server Function ruft nur noch das auf.
- **Reihenfolge der Sperren.** Immer Zeilen (`FOR UPDATE`, bei Rechnungen das Original vor einer Korrektur oder einem Storno), dann Nummernkreis, dann Hash-Kette, die mit dem ersten Audit-Eintrag kommt.

    Die Trigger aus `0065` nehmen sie in derselben Anweisung wie der Audit-Eintrag, die Reihenfolge bleibt also gleich. Wer Zeilen mit einem Fremdschlüssel auf eine Zeile anlegt, die er danach sperrt, sperrt sie vorher (siehe `cancelInvoice`), sonst verklemmen sich zwei gleichzeitige Aufrufe.
    - Ist eine Kontosperre nötig, kommt sie zuerst. Dann sperrt Haben die betroffenen Umsätze nach ID (`lockTransactions` beim Zuordnen und Aufheben, `lockImportObservations` beim Import). Dazu gehören auch Umsätze, die sonst erst ein Fremdschlüssel oder der Trigger `allocations_check` beim Commit sperrt.
    - Vor dem ersten Schreiben sperrt Haben die betroffenen Belege und Rechnungen. Bei mehreren solchen Zielen sperrt `lockPaymentTargets` zuerst die Belege, dann mit `lockInvoices` die Anzahlungen (auch die einer Schlussrechnung), die übrigen Bezugsrechnungen und Ziele ohne `correctsId` und zuletzt die darauf verweisenden Korrekturen und Stornos, jeweils nach ID.

        Die Rückgewährregel einer Korrektur ändert diese Reihenfolge nicht. Das gilt auch beim Aufheben. Bei einer Zahlung von Hand kommt die Zielsperre schon vor dem Anlegen des Umsatzes.
    - Kann eine spätere Rechnungszahlung die IBAN eines Kunden ergänzen, sperrt Haben nach den Rechnungen auch die betroffenen Kontakte nach ID (`FOR NO KEY UPDATE`).
    - Bei Aufteilungen und ihrer Aufhebung folgen die Umsatzsteuer-Voranmeldungen, die Darlehen und die ursprünglichen Überzahlungen, jeweils nach ID. Beim Buchen sperrt Haben danach bei Bedarf die Lohnzahlungen (`haben.lohnzahlung`) und zuletzt die Steuerrückstellung (`haben.steuerrueckstellung`), noch vor dem ersten Teil. Haben bucht die Teile in Eingabereihenfolge und ermittelt offene Beträge erst beim jeweiligen Teil.
    - Storno und Privatkennzeichnung prüfen erst in einer zweiten Abfrage, ob der Umsatz noch offen ist. Das Storno prüft dabei auch die Privatkennzeichnung. So sehen sie auch Änderungen, die während des Wartens auf die Umsatzsperre abgeschlossen wurden.
    - Wer an vorhandene Kontakte Debitoren oder Kreditoren vergibt (DATEV-Export, DATEV-Stammdaten, Umzug), sperrt mit `lockLedgerAccounts` erst alle diese Kontakte nach ID (`FOR NO KEY UPDATE`), dann die Firmenzeile. `updateContact` hält seinen Kontakt schon und nimmt die Firmenzeile danach.
    - Die SEPA-Datei sperrt die gewählten Belege, dann mit `lockContacts` ihre Lieferanten, und prüft danach, dass jede Überweisung noch an die gezeigte IBAN geht.
    - Verbindet jemand eine Bank oder wählt Konten, kann ein Konto neu entstehen und ein anderes aus einer bestehenden Verbindung fallen. Deshalb nimmt `verbindungenSperren` vor allem anderen eine gemeinsame Sperre (Advisory Lock), dann alle Bankverbindungen; vor der ersten Verbindung gibt es noch keine Zeile zum Sperren.
- **Webhooks.** `melden` nimmt die Hash-Kette, bevor es die Webhooks sperrt, auch wenn die Aktion noch nichts Protokolliertes geschrieben hat. Deshalb nimmt auch das Löschen eines Webhooks die Kette vor seiner Zeile.

### Bankumsatz zuordnen

1. `allocateTransaction` → `allocate` in `server/modules/bank/allocation.ts`, in einer Transaktion mit `withActor`.
2. Unter den Sperren prüft Haben Vorzeichen und offenen Betrag des Umsatzes sowie den offenen Betrag der Rechnung oder des Belegs.
3. Haben liest die Firmendaten in der Transaktion (`openBooks`), bildet den Buchungssatz mit `@haben/core` (`invoicePaymentPosting`, `documentPaymentPosting` oder `directPosting`), legt die Zuordnung an und bucht über `ledger.post` auf den Buchungstag des Umsatzes.
4. Der Trigger auf `allocations` prüft noch einmal, dass die Summe der Zuordnungen den Umsatz nicht übersteigt. Bei einem Zahlungseingang merkt sich Haben die IBAN des Kunden, falls noch keine hinterlegt ist.

Aufheben legt eine Gegenzeile und eine Gegenbuchung an, statt etwas zu löschen. Die Gegenbuchung spiegelt die Zeilen der ursprünglichen Buchung; ist das Jahr des Buchungstags in einem anderen Kontenrahmen gebucht, lehnt `post` sie ab (siehe oben).
