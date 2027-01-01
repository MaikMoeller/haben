---
title: "Vorschläge ohne Rechnung und Geldtransit"
description: >-
  Wann Haben eine Buchung ohne Rechnung vorschlägt: Geldtransit, Umsatzsteuer, Minijob-Zentrale, Stammkapital und
  Gelerntes.
---

# Vorschläge ohne Rechnung und Geldtransit

Gibt es keinen passenden offenen Posten oder steht er schon bei einem anderen Umsatz, schlägt Haben anhand der Kontozwecke eine Buchung ohne Rechnung vor, unter **Direkt buchen** als **Vorschlag**, mit der Begründung hinter dem Fragezeichen. Der Umsatz steht dann in der Liste auf „Vorschlag“.

Eigene [Buchungsregeln](bank-buchungsregeln.md) gelten nach den festen Vorschlägen aus den Kontozwecken und vor dem Gelernten.

## Regeln

- **Gegenkonto ist ein eigenes Konto** (Gegen-IBAN gehört zu einem deiner Konten): Geldtransit; ist das Gegenkonto ein Privatkonto, Privat (auf dem Privatkonto selbst gibt es keinen Vorschlag). Das [private Konto eines Zahlungsdienstleisters](bank-dienstleister-privat.md) hat keine IBAN; dort zählen Name des Anbieters und Gegenbetrag.
- **Steuerkonto, Gegenpartei ist das Finanzamt** (Finanzamt, Finanzkasse, Landeshauptkasse, Bundeskasse und ähnliche) **und der Verwendungszweck nennt die Umsatzsteuer** („USt“, „Umsatzsteuer“, „Voranmeldung“): Umsatzsteuer-Voranmeldung (Zahlung oder Erstattung).
    - Nennt er außerdem die Sondervorauszahlung („Sondervorauszahlung“, „SVZ“, „1/11“), schlägt Haben stattdessen Sondervorauszahlung bei Dauerfristverlängerung (Zahlung oder Erstattung) vor.
    - Nennt er eine andere Steuer oder gar keine, gibt es keinen Vorschlag: Auf dem Steuerkonto liegt oft auch die Rücklage für die private Einkommensteuer. Auf anderen Konten schlägt Haben die Umsatzsteuer nie vor.
- **Abbuchung der Minijob-Zentrale** (Knappschaft-Bahn-See), höchstens über die offenen SV-Beiträge aus den festgeschriebenen Lohnabrechnungen: SV-Beiträge an Krankenkasse oder Minijob-Zentrale. In der Liste ohne Markierfeld.
- **Einzahlung auf das Stammkapital** einer GmbH oder UG, solange die [gebuchte Einlage](gmbh.md#stammkapital-und-eröffnungsbilanz) offen ist: ein Eingang genau über den offenen Betrag, ein kleinerer nur, wenn der Verwendungszweck die Einlage nennt („Stammkapital“, „Stammeinlage“, „Einlage“). Gebucht wird gegen das Gesellschafter-Verrechnungskonto.

## Geldtransit zwischen eigenen Konten

Findet Haben auf dem anderen Konto die Gegenbuchung (umgekehrter Betrag, höchstens fünf Tage auseinander, noch offen), bucht **Beide Seiten als Geldtransit buchen** beide Umsätze über das Geldtransitkonto (1360 bzw. 1460), wo sie sich aufheben. Mehrere Überträge mit eindeutiger Gegenbuchung bestätigst du [gemeinsam](bank-umsatzliste.md#vorschläge-bestätigen).

Nennen Bankumsatz und PayPal-Konto [dieselbe Referenz](bank-paypal.md#abgleich-über-die-referenz), geht dieser Geldtransit auch einem passenden Beleg vor. Er steht ohne **Direkt buchen** gleich am Umsatz, und die fünf Tage gelten nicht. Eine Notiz dazu trägst du unter **Direkt buchen** ein oder ergänzt sie danach unter **Zugeordnet**.

Ohne Vorschlag, etwa bei einem Konto „Anderer Zahlungsdienstleister“, dessen Gegenpartei Haben nicht an einem Namen erkennt, wählst du die Gegenbuchung selbst unter **Geldtransit mit eigenem Konto**. Die Liste nennt Umsätze, bei denen alles zutrifft:

- auf einem anderen eigenen Konto, mit umgekehrtem Betrag,
- höchstens fünf Tage auseinander, beide noch ganz offen,
- auf einer Seite ein [Zahlungsdienstleister](bank-auszahlungen.md#auszahlungen), oder es ist die [Sammelabbuchung einer Kreditkarte](bank-kreditkarte.md#abbuchung-vom-girokonto).

**Beide Seiten als Geldtransit buchen** bucht dann beide Umsätze in einem Schritt, auch zwischen zwei Zahlungsdienstleistern; zwischen zwei Bankkonten entscheidet weiter das Gegenkonto.

## Aus früheren Zuordnungen gelernt

Greift weder eine Regel für [offene Posten](bank-vorschlaege.md) noch eine für Buchungen ohne Rechnung, schlägt Haben die Buchungsart vor, mit der du frühere Umsätze derselben Gegenpartei (Gegen-IBAN, sonst Name) in derselben Richtung mindestens zweimal und mehrheitlich gebucht hast.

Der Vorschlag nennt das, etwa „3 von 4 Umsätzen mit dieser Gegen-IBAN so gebucht, zuletzt am 01.10.2026“.

So gelernt werden:

- Kontoführung und Bankgebühren, Privat, Spenden, Mahngebühren und Verzugszinsen (vom Kunden und an Lieferanten) und Zinserträge, jedes [eigene Konto](buchhaltung-eigene-konten.md#eigene-zins--und-privatkonten) für sich;
- [Einnahmen und Ausgaben auf eine Kategorie](bank-kategorie.md), jede Kategorie und jeder Steuersatz für sich, auch mit eigenem Konto: Hast du die Gebühr eines Anbieters zweimal als Telefon gebucht, steht beim dritten Mal „Ausgabe: Telefon (4920)“ (SKR03; in SKR04 „Telefon (6805)“) als Vorschlag da.

    Eine Kategorie, die am Tag des Umsatzes nicht buchbar wäre, schlägt Haben nicht vor.

KOST1 und KOST2 kommen aus denselben Buchungen auf diesem Bankkonto, wenn sie dort immer gleich sind. Buchungen ohne Kostenstelle aus der Zeit, bevor es sie gab, und archivierte Kostenstellen zählen nicht mit. Hast du gewechselt, ohne Kostenstelle oder auf diesem Konto noch nicht so gebucht, gilt die [Vorbelegung des Kontos](bank-direkt-buchen.md#kostenstellen-und-sphären). Mit Sphären buchst du nach einem Wechsel der KOST1 [einzeln](bank-umsatzliste.md#was-sich-bestätigen-lässt). Für [Privates](bank-direkt-buchen.md#privateinlage-und-privatentnahme) schlägt Haben keine Kostenstelle vor.

Nie gelernt werden Geldtransit, alles mit dem Finanzamt, Lohn, Sozialversicherung, Steuerzahlungen und Darlehen. Aus eigenen [Buchungsregeln](bank-buchungsregeln.md) übernommene Vorschläge zählen ebenfalls nicht mit; sonst lehrte eine schmale Regel alle Umsätze derselben Gegenpartei.

Gebucht wird erst mit **Buchen** oder [**… bestätigen**](bank-umsatzliste.md#vorschläge-bestätigen); gelernte Vorschläge bucht Haben nie von selbst, auch nicht mit der [automatischen Zuordnung](bank-automatik.md#eindeutige-zahlungseingänge-automatisch-zuordnen).
