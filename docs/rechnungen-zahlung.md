---
title: "Fälligkeit, Zahlungsziel und Skonto"
description: >-
  Wann eine Rechnung fällig ist, Zahlungsziel je Kunde, Sätze zur Zahlung und bis zu drei Skontostufen auf Rechnungen in Haben.
---

# Fälligkeit und Skonto

Hier stellst du ein, bis wann dein Kunde zahlen soll. Weiter geht es mit:

- [Zahlungskonto, GiroCode und Zahlungslink](rechnungen-zahlungswege.md)
- [Per Lastschrift einziehen](rechnungen-lastschrift.md)
- [Offene Posten senden und Raten vereinbaren](rechnungen-raten.md)
- [Mahnen](rechnungen-mahnen.md)

## Fälligkeit

Fällig ist eine Rechnung am Rechnungsdatum plus Zahlungsziel.

Fällt dieser Tag auf einen Samstag, Sonntag oder gesetzlichen Feiertag im Bundesland aus deinen Firmendaten, gilt der nächste Werktag (§ 193 BGB). Feiertage einzelner Gemeinden zählen nicht, ohne Bundesland nur die bundesweiten.

Bei Zahlungsziel 0 ist die Rechnung am Rechnungsdatum fällig, auch an einem Wochenende.

Unter der Summe steht ein Satz zur Zahlung:

- **Standard:** „Bitte überweisen Sie den Betrag bis zum … unter Angabe der Rechnungsnummer.“ [Skonto](#skonto) folgt dahinter.
- **Eigene Sätze:** Unter **Einstellungen › Belegtexte** kannst du die Sätze für Überweisung, Lastschrift, bereits bezahlte Rechnungen, Storno, Korrektur und Skonto sowie den Schlusssatz von Angeboten und Auftragsbestätigungen auf Deutsch und Englisch anpassen.

    Speichern geht erst, wenn alle Pflichtplatzhalter mindestens einmal vorkommen. Zum Standardtext kehrst du zurück, indem du den eigenen Text leerst und speicherst.

    Mit mehreren [Markenprofilen](beleggestaltung-marken.md#markenprofile) wählst du oben, ob ein Text für alle Marken oder nur für ein Profil gilt; der des Profils geht vor.

    Neue Texte gelten ab dem nächsten Festschreiben; festgeschriebene PDFs bleiben unverändert.
- **Welcher Satz:** Die Auswahl richtet sich weiter nach Zahlungsart und Belegzustand: Lastschrift, bereits bezahlte Rechnungen, Storno, Korrektur und Rechnungen ohne Zahlbetrag zeigen ihren eigenen Satz.

### Zahlungsziel vom Kunden

Das Zahlungsziel aus den [Firmendaten](einrichtung-firmendaten.md#firmendaten) gilt für Kunden ohne eigenes, es ist keine Obergrenze.

Andere Bedingungen für einen Kunden trägst du am [Kontakt](kontakte-felder.md#zahlungsziel-in-tagen) unter **Weitere Angaben › Zahlungsziel in Tagen** ein.

Beispiel: In den Firmendaten stehen 14 Tage, ein Kunde zahlt nach 30 Tagen netto oder mit 2 % Skonto in 20 Tagen. Mit 30 Tagen am Kontakt beginnt eine neue Rechnung an ihn mit diesem Ziel und behält die Skontostufe.

- **Wo es gilt:**
    - beim Wählen des Kunden in einer neuen Rechnung oder [wiederkehrenden Rechnung](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen) und bei **Rechnung schreiben** auf der Seite des Kontakts,
    - für Rechnung, Abschlags- und Schlussrechnung aus einem [Angebot](angebote.md) und die [Rechnung aus einer Auftragsbestätigung](auftragsbestaetigungen.md#rechnungen-zur-auftragsbestätigung),
    - für Entwürfe an die [Store-Gesellschaft](bank-app-stores.md) und das [Abrechnen von Zeiteinträgen](leistungen-abrechnen.md),
    - für wiederkehrende Rechnungen beim Umzug aus [FastBill](fastbill.md#wiederkehrende-rechnungen) und [MOCO](moco.md#wiederkehrende-zusatzleistungen),
    - für [Serienvorlagen aus Lexware Office](lexoffice.md#serienvorlagen) und [wiederkehrende Rechnungen aus sevDesk](sevdesk-vorlagen.md#wiederkehrende-rechnungen) ohne eigenes Ziel oder mit einem, das keine ganze Zahl von 0 bis 120 Tagen ist,
    - in der [REST-API](api-kontakte.md#zahlungsziel-am-kontakt), wenn der Aufruf kein eigenes Ziel nennt.
- **Im Entwurf änderbar:** Hast du das Zahlungsziel selbst eingetragen, bleibt es, wenn du danach den Kunden wechselst. Gespeicherte Entwürfe, Kopien und gespeicherte wiederkehrende Rechnungen behalten ihres.

    Soll eine gespeicherte Vorlage das neue Ziel bekommen, trägst du es dort ein; bis dahin misst Haben auch das Skonto an ihrem alten. Änderst du den Kontakt über den Stift im Entwurf, bleibt der Entwurf, wie er ist.
- **Skonto des Kunden:** Hat der Kunde ein eigenes Zahlungsziel, darf keine seiner Skontostufen länger sein; Speichern nennt sonst die Stufe.

    Hat er keins, zeigt der Kontakt einen Hinweis, wenn eine Stufe länger ist als das Ziel aus den Einstellungen, denn dann entfällt sie auf neuen Rechnungen.

## Skonto

Skonto ist ein Abzug, den der Kunde machen darf, wenn er früh zahlt, etwa 2 % bei Zahlung innerhalb von 10 Tagen.

Im Rechnungseditor stehen unter dem Zahlungsziel bis zu drei **Skontostufen**, je mit **Skonto in %** (bis zu zwei Nachkommastellen) und **Frist in Tagen**.

Neben jeder Stufe zeigt der Editor das Datum, den Skontobetrag und den Zahlbetrag. Mit **Skontostufe hinzufügen** kommt eine weitere Stufe dazu, das Kreuz entfernt eine; ohne Stufe hat die Rechnung kein Skonto.

### Regeln für Skonto

- **Vorgabe:** Das Skonto eines neuen Entwurfs kommt vom Kunden, wenn dort ein eigenes eingetragen ist (siehe [Kontakte](kontakte-felder.md#skonto)), sonst aus den [Firmendaten](einrichtung-firmendaten.md#firmendaten).

    Stufen mit einer Frist länger als das Zahlungsziel der Rechnung lässt Haben dabei weg. Dasselbe gilt für Rechnungen aus einem Angebot, wiederkehrende Rechnungen und Entwürfe aus der [REST-API](api.md).
- **Regeln:** Die Frist zählt ab dem Rechnungsdatum und endet spätestens mit dem Zahlungsziel; eine Stufe mit längerer Frist braucht einen kleineren Satz.

    Skonto gilt immer für den ganzen Rechnungsbetrag. Es gibt es nur bei Rechnungen in Euro, nicht bei Storno und Rechnungskorrektur.
- **Bis zum Festschreiben änderbar:** Danach ist das Skonto wie die ganze Rechnung gesperrt.
- **Auf dem PDF** steht unter der Zahlungsaufforderung je Stufe ein Satz wie „Bei Zahlung bis zum 05.10.2026 gewähren wir 2 % Skonto (95,20 €); Sie überweisen dann 4.664,80 €.“

    Die Frist ist hier ein Datum: Rechnungsdatum plus Tage, ohne Verschiebung auf den nächsten Werktag.

    Fällt dieses Datum auf ein Wochenende oder einen Feiertag, gilt eine Zahlung am nächsten Werktag nach § 193 BGB trotzdem noch als rechtzeitig; so wertet sie der [Bankabgleich](bank-skonto.md#skonto-auf-eigene-rechnungen).

    Der GiroCode bleibt beim vollen Betrag, denn welches Skonto der Kunde nutzt, steht vorher nicht fest.
- **In der E-Rechnung** steht das Skonto maschinenlesbar, so dass die Buchhaltung des Kunden es übernimmt.
- **In der E-Mail** nennt der Platzhalter `{zahlbar}` die Skontofristen mit, etwa „zahlbar bis zum 09.10.2026 ohne Abzug oder bis zum 05.10.2026 abzüglich 2 % Skonto“.

### Wenn der Kunde zahlt

Zahlt der Kunde in der Frist den Betrag abzüglich Skonto, erkennt der [Bankabgleich](bank-skonto.md#skonto-auf-eigene-rechnungen) die Zahlung und bucht das Skonto mit einem Klick aus; bei einer [Barzahlung](kasse-rechnung.md#rechnung-bar-bezahlt) im Kassenbuch ebenso.

Wie das Skonto Erlöse und Umsatzsteuer mindert, steht unter [Ausbuchen](rechnungen-ausbuchen.md#rest-ausbuchen).

Nach der Fälligkeit gilt der volle Betrag: [Mahnungen](rechnungen-mahnen.md) fordern den ganzen offenen Betrag und weisen darauf hin, dass das Skonto entfallen ist.
