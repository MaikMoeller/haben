---
title: "Korrektur mit Rechnung verrechnen, ohne Zahlung"
description: >-
  Offene Rechnung und offene Korrektur ohne Geldfluss ausgleichen: Buchung, Umsatzsteuer, ältere Fehlbuchungen und wie du sie berichtigst.
---

# Rechnung verrechnen

So gleichst du eine [Rechnung](rechnungen.md) mit ihrer [Korrektur](rechnungen-korrigieren.md) aus, ohne dass Geld fließt.

## Verrechnen ohne Zahlung

Eine offene Rechnung und eine offene Korrektur zu ihr gleichst du ohne Geldfluss gegeneinander aus: im Abschnitt **Verrechnung** mit **Mit der Korrektur verrechnen**, mit Korrektur, Datum, Betrag und Grund.

Offen ist danach nur der Rest der Rechnung, die Korrektur ist erledigt.

- Verrechnet wird höchstens bis zum offenen Rest der Rechnung. Eine einzelne Korrektur über den vollen Betrag einer noch unbezahlten Rechnung kannst du nicht verrechnen. Das gilt auch bei einer Schlussrechnung. Willst du die Rechnung ganz aufheben, nimmst du das Storno. Kommt die letzte Korrektur aus dem Fremdsystem, [verrechnet Haben selbst](rechnungen-fremdsystem-storno.md#korrektur-die-den-rest-aufhebt).
- Das Datum ist der Tag der Aufrechnung: nicht vor dem jüngeren der beiden Belege und nicht in der Zukunft.
- Beide Belege müssen festgeschrieben sein; Rechnungen in Fremdwährung verrechnet Haben nicht.

Gebucht wird je Seite eine Buchung über das Verrechnungskonto, das danach auf null steht:

| Seite | Soll | Haben |
| --- | --- | --- |
| Rechnung | 1590 Verrechnungskonto (SKR04 1370) | 1400 Forderungen (SKR04 1200) |
| Korrektur | 1400 Forderungen (SKR04 1200) | 1590 Verrechnungskonto (SKR04 1370) |

Die Verrechnung trägt keine eigene Umsatzsteuer: Die Minderung hängt an der Korrektur (§ 17 Abs. 1 UStG).

Hast du bei Soll vorher Skonto oder einen Forderungsausfall ausgebucht, verteilt Haben dessen Umsatzsteuer mit der Verrechnung neu auf die verbliebenen Steuersätze: am Tag der Ausbuchung, in einem abgeschlossenen Jahr am Tag der Verrechnung.

Das alte Jahr nennt der Abgleich dann weiter (siehe unten); verrechne deshalb möglichst vor dem Jahresabschluss.

In der EÜR ist die Verrechnung kein Zufluss (§ 11 EStG), bei Soll kann sie dort aber [Netto und Umsatzsteuer berichtigen](auswertungen-korrektur.md#korrektur-und-skonto-zu-einer-rechnung); in offenen Posten und Mahnwesen zählt sie wie eine Zahlung.

Ändert die Korrektur die Kostenstelle eines Umsatzes, wechselt er in der EÜR mit der Verrechnung [die Kostenstelle](buchhaltung-kostenstellen.md#eür-datum). Aufgehoben wird im selben Abschnitt mit Datum und Grund, gebucht am Tag der Aufhebung.

## Zahlung bei offener Korrektur

Buchst du eine Zahlung über Bank oder Kasse, verteilt Haben sie schon vor der [Verrechnung](#verrechnen-ohne-zahlung) nach den verbleibenden Entgelten. Das gilt, solange Zahlungen und Ausbuchungen zusammen höchstens den korrigierten Rest decken. Dieser Rest ist der Rechnungsbetrag abzüglich der offenen und der verrechneten Korrekturbeträge.

**Führt die Korrektur einen neuen Steuersatz ein, verrechne sie zuerst.**

Von 1.000,00 € zu 19 % und 100,00 € zu 7 % netto nimmst du 50,00 € zu 7 % zurück. Der Kunde zahlt 1.218,63 € mit 2 % Skonto. Ob du zuerst die Zahlung buchst oder zuerst verrechnest, nach dem Ausbuchen bleiben 980,00 € zu 19 % und 49,00 € zu 7 % netto, zusammen 189,63 € Umsatzsteuer.

Geht **mehr als der korrigierte Rest** ein, berücksichtigt Haben bei der Aufteilung nur die bereits verrechneten Beträge. Ohne Verrechnung zählt die volle Rechnung. **Diese Aufteilung mit Steuerberatung abstimmen.** Bei Ist mindert erst die Erstattung die vereinnahmte Umsatzsteuer (§ 13 Abs. 1 Nr. 1 Buchst. b und § 17 Abs. 1 UStG).

Eine Zahlung, die du vor der Korrektur oder mit einer älteren Version gebucht hast, behält ihre Aufteilung. Bei Ist gleicht die nächste Zahlung auf den korrigierten Rest den Unterschied aus. Buchst du den ganzen Rest aus, bleibt es bei der alten Aufteilung.

## Zahlung nach der Verrechnung

Haben teilt sie nach den Steuersätzen auf, die nach der Korrektur gelten, auch nach einem Satz, den erst die Korrektur einführt.

Beispiel bei Ist: Rechnung über 1.000,00 € und 100,00 € netto zu 19 %, die Korrektur stellt die zweite Position auf 7 % um.

Die Restzahlung von 1.297,00 € meldet:

- 1.000,00 € zu 19 %,
- 100,00 € zu 7 %.

Grundlage: § 13 Abs. 1 Nr. 1 Buchst. b, § 14c Abs. 1 Satz 2 mit § 17 Abs. 1 UStG, UStAE 14c.1 Abs. 5.

## Ältere Buchungen berichtigen

Frühere Versionen verteilten Zahlungen und Ausbuchungen nach einer Verrechnung auch auf einen Steuersatz, den die Korrektur schon ganz zurückgenommen hatte, und ließen einen Satz weg, den erst die Korrektur einführt.

Der [Abgleich im Journal](buchhaltung-abgleich.md) nennt solche Rechnungen mit dem gebuchten und dem richtigen Betrag. Von selbst bucht Haben nichts um.

Ist das genannte Jahr abgeschlossen, lies zuerst [Abgeschlossenes Jahr](#abgeschlossenes-jahr). Nennt der Abgleich für eine Rechnung beide Einträge, gilt der zweite:

- **„Umsatzsteuer … aus der Steuerumbuchung“:** Die nächste Änderung an der Rechnung berichtigt die Umsatzsteuer am Tag der alten Zahlung oder Ausbuchung mit, etwa eine Zahlung, Ausbuchung, Korrektur oder die Schlussrechnung.

    Steht keine an, hebst du die alte Zahlung oder Ausbuchung auf und buchst sie neu. War die Voranmeldung für den alten Monat schon gesendet, gibst du sie [berichtigt](umsatzsteuer-abgeben.md#berichtigte-anmeldung) ab.
- **„(Zahlung nach der Verrechnung): Entgelt zu …“**, bei Soll „(Ausbuchung nach der Korrektur)“:
    - Die Beträge gelten für alle Zahlungen bzw. Ausbuchungen der Rechnung in diesem Jahr, der Monat für die letzte falsche.
    - Heb alle seit der Verrechnung auf, bei Soll die erste Ausbuchung nach der Korrektur und alle Zahlungen und Ausbuchungen danach.
    - Buch sie in derselben Reihenfolge neu.
    - Eine weitere Zahlung, bei Soll eine weitere Ausbuchung, gleicht den Fehler nur in der Summe aus; der alte Monat bleibt falsch.

### So hebst du auf und buchst neu

- **Zahlung über die Bank:** [Zuordnung aufheben](bank-aufheben.md) mit dem Tag der Zahlung und neu zuordnen. Ändert sich dadurch eine schon gesendete Voranmeldung, gibst du sie berichtigt ab.
- **Bareinnahme oder einzelne Ausbuchung:** im [Kassenbuch](kasse-rechnung.md) stornieren bzw. unter **Ausbuchungen** aufheben und mit dem heutigen Datum neu buchen. Haben bucht die Rücknahme heute, der alte Monat ändert sich nicht; mit dem alten Datum stünde der Betrag dort doppelt.

### Abgeschlossenes Jahr

Eine Zahlung über die Bank lässt sich dort nicht mehr aufheben.

Was den Fehler sonst berichtigt oder ausgleicht, bucht Haben ins offene Jahr, auch eine Bareinnahme oder Ausbuchung, die du heute zurücknimmst und neu buchst. Der Abgleich nennt die Rechnung im alten Jahr trotzdem weiter:

Die Umsatzsteuer gehört ins Jahr der Zahlung ([§ 16 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__16.html)), bei Soll ins Jahr der Ausbuchung ([§ 17 Abs. 1 Satz 8 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html)). Die Umsatzsteuererklärung des alten Jahres bleibt also falsch.

Steht dabei der Hinweis, dass Haben die Umsatzsteuer „erst in einem späteren Jahr berichtigt“ hat, buchst du nichts mehr neu.

Ob du die Erklärung des alten Jahres berichtigst ([§ 153 Abs. 1 AO](https://www.gesetze-im-internet.de/ao_1977/__153.html)), klärst du vor der Änderung mit deiner Steuerberatung. Berichtigst du sie, darf der Betrag nicht zusätzlich in der neuen Voranmeldung bleiben.

## Storno nach Korrektur oder Verrechnung { #storno-nach-verrechnung-oder-ausbuchung }

Stornierst du eine korrigierte oder verrechnete Rechnung, nimmt die Rückzahlung die Steueranteile der Zahlungen zurück. Das gilt auch, wenn die Korrektur beim Bezahlen noch offen war (§ 17 Abs. 2 Nr. 3 UStG).
