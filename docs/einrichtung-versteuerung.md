---
title: "Ist oder Soll, SKR03 oder SKR04, Sperren"
description: >-
  Ist- oder Soll-Versteuerung und den Kontenrahmen SKR03 oder SKR04 wählen, und wann Haben eine Umstellung
  sperrt.
---

# Versteuerung und Kontenrahmen

## Versteuerung: Ist oder Soll

Die Einstellung bestimmt, wann die Umsatzsteuer aus deinen Rechnungen in der Voranmeldung landet.

| | Ist (nach vereinnahmten Entgelten) | Soll (nach vereinbarten Entgelten) |
| --- | --- | --- |
| Buchung beim Festschreiben | Forderung an Erlöse und „Umsatzsteuer nicht fällig“ | Forderung an Erlöse und Umsatzsteuer |
| Umsatzsteuer in der Voranmeldung | im Monat des zugeordneten Zahlungseingangs, bei Teilzahlungen anteilig | im Monat des Rechnungsdatums |
| Zahlungseingang im Bankabgleich | bucht den Steueranteil von „nicht fällig“ auf „Umsatzsteuer“ um | nur Bank an Forderungen |

- **Vorsteuer:** Die Vorsteuer aus Belegen zählt in beiden Fällen nach Belegdatum, § 13b und innergemeinschaftlicher Erwerb im Monat der Entstehung ([§ 13b als Leistungsempfänger](umsatzsteuer-vorsteuer.md#-13b-als-leistungsempfänger)).
- **Bankabgleich bei Ist:** Bei Ist-Versteuerung ist der Bankabgleich Pflicht: Ein nicht zugeordneter Zahlungseingang fehlt sonst in der Voranmeldung, und die Vorprüfung warnt davor.
- **Wirkung:** Die Einstellung wirkt auf alles, was danach gebucht wird. Bereits festgeschriebene Rechnungen behalten ihre Buchung.
- **Umstellen:** nur, solange es im laufenden Jahr keine Buchungen und keine offenen Rechnungen gibt (siehe [unten](#wann-sich-die-einstellungen-ändern-lassen)).
- **Erlaubnis:** Ob du Ist-Versteuerung nutzen darfst, entscheidet das Finanzamt; das klärst du mit deiner Steuerberatung.

Details zur Berechnung stehen unter [Wie die Kennzahlen entstehen](umsatzsteuer-kennzahlen.md).

## Kontenrahmen: SKR03 oder SKR04

Der Kontenrahmen legt fest, auf welche Kontonummern Haben bucht. Wähle denselben wie in Lexware Office oder bei deiner Steuerberatung.

- **Wirkung:** auf alle Buchungen (Rechnungen, Belege, Zahlungen) und auf die Kontonamen im Journal. Jede Buchung speichert den Kontenrahmen, mit dem sie erstellt wurde; ein späterer Wechsel ändert bestehende Buchungen nicht.
- **Wechsel:** nur zum Jahresbeginn, bevor im neuen Jahr gebucht wird.
- **GmbH und UG:** Der Kontenrahmen ist ab der ersten Buchung fest: Die Bestandskonten tragen ihre Salden vor, und im neuen Kontenrahmen kämen die Vorträge nicht an. Einen Wechsel stellt die Steuerberatung mit einer neuen Eröffnungsbilanz um.

    Bei abweichendem Wirtschaftsjahr ist der Kontenrahmen auch vor der ersten Buchung fest: Ein Wechsel ginge nur zum Beginn eines Wirtschaftsjahres, und den kann Haben noch nicht. Vor der ersten Buchung stellst du dafür erst den Beginn auf Januar.

Einige Beispiele:

| Konto | SKR03 | SKR04 |
| --- | --- | --- |
| Forderungen | 1400 | 1200 |
| Erlöse 19 % | 8400 | 4400 |
| Umsatzsteuer nicht fällig 19 % | 1766 | 3816 |
| Vorsteuer 19 % | 1576 | 1406 |
| Verbindlichkeiten | 1600 | 3300 |
| Bank (Bankkonten ohne eigenes [Sachkonto](bank-konto-einstellungen.md#sachkonto)) | 1200 | 1800 |

Die vollständige Zuordnung steht unter [Kontenrahmen](buchhaltung-kontenrahmen.md), die der Belegkategorien unter [Aufwandskonten](buchhaltung-aufwandskonten.md); stimme sie vor dem Echtbetrieb mit der Steuerberatung ab.

## Wann sich die Einstellungen ändern lassen

Haben sperrt den Wechsel von Kontenrahmen und Versteuerung sowie das Einschalten der Kleinunternehmerregelung, sobald es im laufenden Kalenderjahr eine Buchung gibt. Unter dem ausgegrauten Feld steht der Grund. Die Sperre gilt auch über die API.

| Einstellung | Gesperrt, wenn |
| --- | --- |
| Kontenrahmen | im laufenden Jahr gebucht wurde; bei Bilanzierung ab der ersten Buchung; solange ein Beginn des Wirtschaftsjahres außer Januar gespeichert ist |
| Beginn des Wirtschaftsjahres (GmbH und UG) | es eine Buchung oder einen Jahresabschluss gibt |
| Versteuerung (Ist oder Soll) | im laufenden Jahr gebucht wurde oder Rechnungen noch offen sind; ihre Umsatzsteuer würde sonst doppelt oder gar nicht angemeldet |
| Kleinunternehmer einschalten | im laufenden Jahr gebucht wurde oder Vorsteuer auf ihre Umbuchung in dieses oder ein späteres Jahr wartet |
| Kleinunternehmer ausschalten | nie; zum Tag der Regelbesteuerung siehe [Wechsel zur Regelbesteuerung](einrichtung-kleinunternehmer.md#wechsel-zur-regelbesteuerung) |
| Rechtsform (außer Einzelunternehmen ↔ e.K.) | überhaupt schon gebucht wurde oder eine neue Anzahlungsanforderung im Bilanzverfahren festgeschrieben ist |

Für das Vorjahr gelten die bisherigen Einstellungen weiter, auch für die Umsatzsteuererklärung und die Voranmeldung für Dezember. Beim Wechsel vom Kleinunternehmer zählt der gespeicherte Tag der Regelbesteuerung.

- **Umbuchungen in ein späteres Jahr** (Vorsteuer und § 13b einer Leistung im neuen Jahr, [Vorsteuer (Kz 66)](umsatzsteuer-vorsteuer.md#vorsteuer-kz-66)) bucht Haben erst an ihrem Tag.

    Wer im Dezember die Rechnung einer Jahreslizenz für das Folgejahr bucht, kann im Januar Kontenrahmen und Versteuerung noch umstellen.
- **Kleinunternehmer einschalten** geht erst für ein Jahr, in das keine Vorsteuer mehr wartet, denn als Kleinunternehmer entfiele ihr Abzug ([§ 15 Abs. 2 Satz 1 Nr. 1](https://www.gesetze-im-internet.de/ustg_1980/__15.html) mit [§ 19 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__19.html), UStAE 15.1 Abs. 6); die Meldung nennt die Belege.

    Storniere sie und erfasse sie neu mit **Abziehbare Vorsteuer in %** 0 ([Anteiliger Vorsteuerabzug](belege-buchen.md#anteiliger-vorsteuerabzug)), solange der Zeitraum ihrer Buchung nicht gemeldet ist.
- **Schon abgezogene Vorsteuer** ist beim Übergang zum Kleinunternehmer nach § 15a UStG zu berichtigen, soweit die Bagatellgrenzen des § 44 UStDV überschritten sind (UStAE 15.1 Abs. 6 Satz 2).

    Das rechnet Haben nicht, und für ein Jahr als Kleinunternehmer übermittelt Haben keine Umsatzsteuererklärung ([Umsatzsteuererklärung](jahreserklaerung-umsatzsteuer.md#umsatzsteuererklärung)); kläre mit der Steuerberatung, wie die Berichtigung zum Finanzamt kommt.

Ins Vorjahr buchen geht nach einem Wechsel nur noch, wo es nicht von der Einstellung abhängt:

- **Kontenrahmen:** In ein Jahr, das im alten Kontenrahmen gebucht ist, bucht Haben nichts mehr, auch keine Gegenbuchung beim Aufheben einer Zuordnung. Ordne Zahlungen des Vorjahres also vor dem Wechsel richtig zu.
- **Versteuerung:** Eine Rechnung mit Datum im Vorjahr lässt sich nicht mehr festschreiben; ihre Umsatzsteuer stünde sonst doppelt (Soll → Ist) oder gar nicht (Ist → Soll) in den Voranmeldungen.

    Schreibe Entwürfe des Vorjahres vor dem Wechsel fest oder gib ihnen ein Datum im neuen Jahr.

Kläre einen Wechsel vorher mit deiner Steuerberatung.
