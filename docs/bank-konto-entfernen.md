---
title: "Bankkonto ausschließen oder stilllegen"
description: >-
  Fremdes oder aufgelöstes Konto in Haben loswerden: Unterschied zwischen Ausschließen und Stilllegen, Bedingungen und
  Folgen.
---

# Konto ausschließen oder stilllegen

Gehört ein Konto nicht zu dieser Firma, [schließt du es aus](#fremdes-konto-ausschließen). Ist ein Geschäftskonto aufgelöst, [legst du es still](#konto-stilllegen).

## Fremdes Konto ausschließen

Gibt ein Bankzugang auch das Konto einer zweiten Firma frei, lässt du es beim Verbinden weg. Ist es schon angelegt, oder ist ein Konto versehentlich entstanden, auch bei einem Zahlungsdienstleister, schließt du es aus, denn importierte Umsätze lassen sich nicht löschen: unter **Verbindungen** an seiner Zeile **⋯ › Konto ausschließen …**.

Ebenso ersetzt du eine Kreditkarte nach einem [Import mit falschem Vorzeichen](bank-vorzeichen.md#mit-falschem-vorzeichen-importiert).

Das geht nur, **solange kein Umsatz des Kontos zugeordnet, verrechnet oder ausgebucht ist und es keinen [Kontoauszug](bank-kontoauszuege.md) im Entwurf oder festgeschrieben und nicht storniert hat**.

Hast du schon gebucht, hebst du zuerst alle [Zuordnungen](bank-aufheben.md), Verrechnungen und Ausbuchungen auf. Die Meldung beim Ausschließen nennt einen Umsatz, der noch im Weg steht. Ist die Liste **Zugeordnet** leer, schau unter **Offen** nach. Dort stehen auch teilweise zugeordnete Umsätze.

Ein Konto mit einem [Storno eines Umsatzes von Hand](bank-von-hand.md#stornieren) lässt sich nicht ausschließen, denn dessen Verrechnung bleibt. Ruft Haben die Umsätze eines Zahlungsdienstleisters oder Stores über eine Verbindung ab, entfernst du diese zuerst (außer bei Amazon).

Ein ausgeschlossenes Konto:

- steht nicht mehr unter den Kacheln und fehlt in Bankabgleich, Vorschlägen, Übersicht, Überweisungen und Lastschriften, in der Vorprüfung der Voranmeldung und in der Jahresauswahl der Auswertungen;
- fehlt in den Bankdateien (`bank/`) und Stammdaten des [Jahresarchivs](exporte-jahresarchiv.md#jahresexport), außer ein Umsatz war schon einmal zugeordnet, verrechnet oder ausgebucht: Dann bleiben Konto, Umsätze und Importe darin, auch wenn alles aufgehoben ist.

    Die im Archivjahr protokollierten Änderungen am Konto bleiben in jedem Fall mit dem Kontonamen und, falls vorhanden, der IBAN in `protokoll/audit.csv`;
- wird beim automatischen Abruf übersprungen; die Verbindung selbst läuft für die anderen Konten weiter;
- nimmt keinen Import an.

Gelöscht wird nichts, und der Schritt steht im [Änderungsprotokoll](buchhaltung-unveraenderbar.md#änderungsprotokoll). Unter **Ausgeschlossene Konten** am Ende der Seite **Verbindungen** nimmst du ein Konto mit **… wieder aufnehmen** zurück; dann ist alles wie vorher da.

## Konto stilllegen

Ist ein Geschäftskonto bei der Bank aufgelöst, etwa nach einem Bankwechsel, legst du es still: unter **Einstellungen › Bank** an seiner Zeile **⋯ › Konto stilllegen …**, mit dem letzten Tag des Kontos. Das gilt auch für das Konto eines Zahlungsdienstleisters.

Das geht, **sobald kein Umsatz des Kontos mehr offen ist**. Der letzte Tag liegt frühestens am Tag des letzten Umsatzes und nicht in der Zukunft.

Ein stillgelegtes Konto:

- behält alle Umsätze in Umsatzliste, Journal, Auswertungen, Jahresauswahl und [Jahresarchiv](exporte-jahresarchiv.md#jahresexport); seine Kachel unter **Bank** entfällt. Über **Einstellungen › Bank › Stillgelegte Konten › Umsätze von …** öffnest du die Umsatzliste dieses Kontos mit dem Filter **Alle**;
- steht unter **Einstellungen › Bank** nicht mehr bei den laufenden Konten und zeigt keinen Status wie „Veraltet“ oder „Abgelaufen“; hat seine Verbindung kein laufendes Konto mehr, bleibt sie dort als Zeile „… · Konto stillgelegt“ zum Trennen stehen;
- wird bei jedem Abruf übersprungen, auch bei „Jetzt abrufen“ und „Alle abrufen“; die Verbindung selbst läuft für die anderen Konten weiter. Eine neue [Verbindung eines Zahlungsdienstleisters](bank-verbindungen-api.md#welches-konto-eine-verbindung-füllt) nimmt es nicht als Konto;
- nimmt eine Datei noch an, etwa den letzten Kontoauszug: Umsätze bis zum letzten Tag importiert Haben, spätere lässt es aus und nennt sie in der Meldung. Von Hand trägst du ebenfalls nur Umsätze bis zum letzten Tag ein;
- lehnt die Lieferung einer [externen Quelle](bank-verbinden.md#externe-quelle) ab, sobald sie Umsätze nach dem letzten Tag enthält; schon abgerufene Berichte eines Stores nach dem letzten Tag übernimmt Haben nicht;
- fehlt als Auftraggeber- und Gläubigerkonto bei Überweisungen und Lastschriften und im Start der [Liquiditätsvorschau](liquiditaet.md);
- gilt in der [BWA](bwa-hinweise.md) nicht mehr als Konto, dessen Umsätze fehlen, auch nicht für Zeiträume vor dem letzten Tag: Importiere den letzten Kontoauszug, bevor du stilllegst.

Gelöscht und umgebucht wird nichts: Einen Restsaldo buchst du als Geldtransit auf das neue Konto, bevor du stilllegst.

Der Schritt steht im [Änderungsprotokoll](buchhaltung-unveraenderbar.md#änderungsprotokoll). Unter **Stillgelegte Konten** am Ende der Verbindungen nimmst du ein Konto mit **… wieder aufnehmen** zurück; dann laufen Abruf und Status wie vorher.

Gehört ein Konto gar nicht zu dieser Firma, [schließt du es aus](#fremdes-konto-ausschließen); dann verschwinden auch seine Umsätze aus den Ansichten. Ein schon stillgelegtes Konto nimmst du dafür zuerst unter **Stillgelegte Konten** mit **… wieder aufnehmen** zurück.
