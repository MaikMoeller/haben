---
title: "sevDesk: Vorlagen, Aufträge und Voranmeldungen"
description: >-
  Wiederkehrende Belege und Rechnungen, Angebote, Mahnungen, übermittelte Voranmeldungen, Versteuerung und
  Gewinnermittlung aus sevDesk.
---

# Vorlagen und Aufträge

## Vorlagen für wiederkehrende Belege

Eine Vorlage für wiederkehrende Belege wird ein [Dauerbeleg](belege-dauerbelege.md), **angehalten**: Haben legt daraus nichts an, bis du ihn geprüft und fortgesetzt hast. Übernommen werden Lieferant, Nummer, Beträge je Steuersatz, Datei, Intervall, nächster Termin und das Startdatum als Vertragsbeginn.

Kategorie und Bezahlung kennt die Vorlage nicht: Haben setzt „Sonstiger Aufwand“ und das Geschäftskonto; ändere beides und lade bei einer Vorlage ohne Datei den Vertrag hoch, bevor du fortsetzt ([Ändern, pausieren, beenden](belege-dauerbelege.md#ändern-pausieren-beenden)). Vorlagen für Einnahmen, in Fremdwährung, mit negativer Summe, anderem Intervall oder Steuersatz nennt der Abruf; lege sie selbst an.

## Wiederkehrende Rechnungen

Jede Vorlage kommt als [wiederkehrende Rechnung](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen), **pausiert**, mit „Als Entwurf anlegen“, ohne E-Mail und mit Zahlungsart Überweisung, gleich welchen Status sie in sevDesk hatte. Vor dem Aktivieren:

1. **Platzhalter** wie `[%KONTAKTPERSON%]` ersetzen: Haben übernimmt sie als Text und listet sie auf der Seite der Vorlage; nimm die [Platzhalter von Haben](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen) oder festen Text.
2. **Leistungszeitraum** prüfen: Haben liest an den erzeugten Rechnungen ab, ob vorschüssig oder nachfällig. Ist es unklar, setze ihn selbst.
3. **Nächste Rechnung am** prüfen: Ein Termin in der Vergangenheit holt die verpassten Termine nach.
4. Die Vorlage in sevDesk deaktivieren, dann in Haben unter **Am Termin** **Vorlage aktiv** anhaken.

Nicht übernommen und als offener Punkt genannt werden Vorlagen mit anderem Intervall, in Fremdwährung, mit anderem Steuersatz, Rabatt an einer Position, ohne Positionen, mit anderer Steuerart oder ohne übernommenen Kunden; Skonto nennt Haben.

Nennt die Vorlage kein Zahlungsziel, gilt das [des Kunden in Haben](rechnungen-zahlung.md#zahlungsziel-vom-kunden), sonst das aus deinen Firmendaten. Dasselbe gilt für ein Ziel, das keine ganze Zahl von 0 bis 120 Tagen ist; dann steht ein Hinweis auf der Seite der Vorlage.

Ein neuer Abruf überspringt übernommene Vorlagen, auch gelöschte.

## Angebote, Auftragsbestätigungen und Lieferscheine

Haben archiviert sie unter **Archiv › Auftragsdokumente**, auch Entwürfe und teilweise berechnete, mit Positionen, Folgebeziehungen und PDF, durchsuchbar nach Nummer, Kontakt und [Text im PDF](suche.md#was-sie-findet). Sie buchen nichts, erzeugen keine Forderung und zählen in keiner Summe.

Das PDF holt Haben automatisch nur in den Buchhaltungsversionen 1.0 und 2.0 und nur, wenn sich das Dokument seit der Archivkopie nicht geändert hat; ein fehlendes PDF hängst du auf der Detailseite an (bis 20 MB, „manuell nachgereicht“). Im Jahresexport stehen sie unter `sevdesk/auftraege/`.

## Mahnungen

Haben archiviert jede gespeicherte Mahnstufe mit Datum, Frist, gemahntem Betrag und PDF; die gemahnte Rechnung zeigt sie unter **Mahnungen**. Mahnungen sind keine Forderung und zählen in keiner Summe.

Bei einer übernommenen offenen Rechnung zählt die höchste Stufe im [Mahnwesen](rechnungen-mahnen.md#mahnen): Stufe 1 als Zahlungserinnerung, jede höhere als 1. Mahnung; danach schlägt Haben die letzte Mahnung vor. Mahngebühren und Zinsen übernimmt Haben nicht.

## Übermittelte Voranmeldungen

Haben archiviert jede Voranmeldung, die sevDesk an ELSTER übermittelt hat, mit Kennzahlen und Protokoll, unter **Archiv › Voranmeldungen**; Testübermittlungen nicht.

Sie sind nur ein Nachweis: Haben rechnet sie nicht neu, sendet sie nicht und zählt sie nicht als [Voranmeldung in Haben](umsatzsteuer.md). Ihre Protokolle zählen bei „ELSTER-Protokolle archiviert“ mit; du musst sie nicht noch einmal ablegen.

### Versteuerung wie in sevDesk

Ob sevDesk nach Ist oder Soll versteuert hat, steht in den Voranmeldungen. Weicht das von Haben ab, nennt der Abgleich die Zeiträume; prüfe die [Versteuerung](einrichtung-versteuerung.md#versteuerung-ist-oder-soll) mit **Zur Einrichtung**.

Dazu holt Haben den Verlauf der Buchhaltungseinstellungen: Versteuerung, Kleinunternehmer und Gewinnermittlung je Änderung.

Stand sevDesk in einem Jahr mit Daten aus sevDesk anders als Haben, nennt die Karte des Jahres die Stände mit dem Tag der Änderung. sevDesk speichert nur diesen Tag, nicht den Monat, ab dem die Änderung galt: Eine Umstellung auf Ist am 29. Dezember kann schon für das 4. Quartal gelten. Haben stellt nichts selbst um.

### Gewinnermittlung von sevDesk

Je Jahr mit Belegen oder Voranmeldungen holt Haben die Gewinnermittlung von sevDesk: als EÜR nach Zu- und Abfluss, als GuV nach Belegdatum, wenn sevDesk zum Jahresende auf GuV stand.

Die EÜR zählt auch in einem Jahr mit Soll-Versteuerung nach Zahlung (belegt für ein Jahr, das teils Soll war). Scheitert der Abruf für ein Jahr, bleibt dessen letzter Stand.

Die Karte des Jahres zeigt unter **EÜR in sevDesk** Einnahmen, Umsatzsteuer, Ausgaben und Vorsteuer neben denselben Summen aus den übernommenen Belegen mit Differenz sowie den Gewinn von sevDesk (ohne Haben-Wert und Differenz).

Haben rechnet dafür je Beleg den Teil, der im Jahr gezahlt wurde. Bei der GuV heißt der Abschnitt **GuV in sevDesk**, ohne Umsatzsteuer und Vorsteuer, und beide Seiten zählen nach Belegdatum.

Kleine Differenzen sind normal. Größere haben meist einen dieser Gründe:

- sevDesk zählt bei den Ausgaben die Abschreibung, Haben die Anschaffung.
- sevDesk rechnet Konten wie Darlehen mit, die Haben weder als Einnahme noch als Ausgabe zählt.
- Ein Beleg ohne klare Einzelzahlungen fehlt auf der Seite von Haben. Die Karte nennt ihre Zahl.

Umsatzsteuer an das und Erstattungen vom Finanzamt stehen nur im Gewinn von sevDesk.
