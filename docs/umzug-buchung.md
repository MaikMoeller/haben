---
title: "Wie Haben übernommene offene Posten bucht"
description: >-
  Buchung gegen den Saldenvortrag, Umsatz- und Vorsteuer je Fall und der Wechsel zwischen Kleinunternehmer und
  Regelbesteuerung beim Umzug.
---

# Wie gebucht wird

Das gilt für die offenen Posten, die du in [Schritt 3](umzug-offene-posten.md) übernimmst.

Erlös und Aufwand stehen schon in den alten Büchern. Haben bucht deshalb gegen den Saldenvortrag (Konto 9000), am Tag nach dem Stichtag; die Buchungssätze stehen unter [Buchungssätze](buchhaltung-buchungssaetze-umzug.md#eröffnungsbuchungen-für-offene-posten-aus-lexoffice).

| Fall | Umsatz- bzw. Vorsteuer |
| --- | --- |
| Rechnung, Ist-Versteuerung | Noch nicht angemeldet; fällig mit dem Zahlungseingang in Haben, in der Voranmeldung des Zahlungsmonats |
| Rechnung, Soll-Versteuerung | Schon im alten Programm angemeldet; Haben zählt sie nicht noch einmal |
| Rechnung zu 0 % | Ohne Kennzahl, auch Zahlung, Ausbuchung, Storno und Korrektur in Haben: Haben übernimmt Rechnungen aus Lexware Office und sevDesk als „Regulär“ ohne ihre Steuerart, und 0 % kann dort auch steuerfrei, Ausland oder Kleinunternehmer sein. War es Photovoltaik (§ 12 Abs. 3 UStG), trägst du in der Voranmeldung unter [Werte von Hand ändern](umsatzsteuer-abgeben.md#werte-von-hand-ändern) in Kz 87 ein, was Haben sonst melden würde: bei Ist Zahlungen und Erstattungen, bei Soll nur Minderungen wie Skonto, Forderungsausfall (auch in Kz 50), Storno und Korrektur. Die [Umsatzsteuererklärung](jahreserklaerung-umsatzsteuer.md#umsatzsteuererklärung) rechnet Haben ohne diese Beträge |
| Eingangsbeleg | Vorsteuer schon im alten Programm angemeldet; Haben zählt sie nicht noch einmal |
| Eingangsbeleg als Kleinunternehmer oder [ohne Vorsteuerabzug](belege-buchen.md#ohne-vorsteuerabzug) | Keine Vorsteuer ([§ 15 Abs. 2 Satz 1 Nr. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html), als Kleinunternehmer mit [§ 19 Abs. 1](https://www.gesetze-im-internet.de/ustg_1980/__19.html)); die Zahlung zählt in der EÜR brutto in der Kategorie jeder Position |
| Eingangsbeleg mit Einfuhrumsatzsteuer aus Lexware Office | Die Position bekommt die Kategorie [Einfuhrumsatzsteuer](belege-einfuhr.md) und zählt mit der Zahlung in der EÜR als gezahlte Vorsteuer. Kz 62 steht schon in der Voranmeldung des alten Programms; Haben meldet sie nicht noch einmal. Ohne Vorsteuerabzug bleibt der Betrag Betriebsausgabe unter „Sonstiger Aufwand“ |
| Eingangsbeleg mit [nicht abziehbaren Geschenken](belege-kategorien.md) | Keine Vorsteuer aus dieser Position, die übrigen behalten sie ([§ 15 Abs. 1a UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html)); ihr Anteil an der Zahlung zählt in der EÜR brutto in der Spalte „nicht abziehbar“. Hat das alte Programm die Vorsteuer abgezogen, korrigierst du dort |
| Gutschrift an einen Kunden, Ist-Versteuerung | Minderung noch nicht angemeldet; die Rückzahlung im Bankabgleich mindert sie im Monat der Zahlung ([§ 17 Abs. 1 Satz 8 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html)) |
| Gutschrift an einen Kunden (Soll) oder vom Lieferanten | Mit dem Datum der Gutschrift im alten Programm gemeldet; Haben zählt sie nicht noch einmal. Erstattet sie schon Bezahltes, wäre die Minderung erst mit der Rückzahlung fällig (§ 17 Abs. 1 Satz 8 UStG); eine Abweichung zeigt der Abgleich |

Ob Haben bei einem übernommenen Eingangsbeleg Vorsteuer abzieht, richtet sich nach dem Kleinunternehmer-Stand am Tag der Leistung, nicht nach dem Eingang der Rechnung oder dem Tag der Übernahme ([UStAE 15.1 Abs. 5 und 6](https://usth.bundesfinanzministerium.de/usth/2024/A-Umsatzsteuergesetz/IV-Steuer-und-Vorsteuer/Paragraf-15/ae-15-1.html)):

- Den Tag der Leistung nimmt Haben aus dem Leistungsdatum, wenn das alte Programm eines mitliefert, sonst das Belegdatum.

    Bei einem Leistungszeitraum ist es sein letzter Tag, auch wenn er über den Wechsel reicht: Eine sonstige Leistung über einen Zeitraum ist erst mit seinem Ende ausgeführt ([UStAE 13.1 Abs. 3 Satz 2](https://usth.bundesfinanzministerium.de/usth/2024/A-Umsatzsteuergesetz/IV-Steuer-und-Vorsteuer/Paragraf-13/ae-13-1.html)).
- Waren Teilleistungen vereinbart, etwa je Monat, oder fasst der Beleg mehrere Lieferungen oder Leistungen zusammen, zählt jede für sich (UStAE 15.2 Abs. 2 Satz 11, 13.1 Abs. 2 Satz 3 und Abs. 3 Satz 1).

    Das weiß Haben nicht; reicht ein solcher Beleg über den Wechsel, kläre ihn mit der Steuerberatung.
- Den Tag des Wechsels kennt Haben aus „Regelbesteuerung ab“: in den [Firmendaten](einrichtung-kleinunternehmer.md#wechsel-zur-regelbesteuerung) oder, wenn du bis zum Umzug Kleinunternehmer warst, in den [Fragen zur Einrichtung](einrichtung-fragen.md#fragen-zur-einrichtung) bei „Warst du vorher Kleinunternehmer?“.

    Sonst ist es der Tag, an dem du den Haken in den Firmendaten geändert hast, beim Wechsel zum Kleinunternehmer der 1. Januar des Jahres, in dem du ihn gesetzt hast. Trage den Tag ein oder setze den Haken vor der ersten Übernahme. Die Übernahmebuchung am Tag nach dem Stichtag sperrt diesen und frühere Wechseltage.
- Warst du am Belegdatum Kleinunternehmer, am Tag der Leistung aber regelbesteuert, etwa bei einer Vorauszahlungsrechnung vor dem Wechsel zur Regelbesteuerung oder bei einer Rechnung nach dem Wechsel zum Kleinunternehmer für eine Leistung davor, zieht Haben die Vorsteuer ab.

    Das alte Programm hat sie nicht angemeldet, darauf weist die Notiz am Beleg hin. Trage sie nach:
    - für die Zeit, in der du Leistung und Rechnung beide hattest ([UStAE 15.2 Abs. 2 Satz 6](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile&v=44#page=584)), bei Zahlung nach dem Wechsel, aber vor der Leistung, für die Zeit der Zahlung ([UStAE 15.3 Abs. 1 Satz 2](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile&v=44#page=615)),
    - Einfuhrumsatzsteuer für die Zeit der Einfuhr (Kz 62): Abziehbar ist sie mit dem Bescheid des Zolls, sobald sie entstanden ist, auch unbezahlt ([§ 15 Abs. 1 Satz 1 Nr. 2 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html), [UStAE 15.8 Abs. 7](https://usth.bundesfinanzministerium.de/usth/2024/A-Umsatzsteuergesetz/IV-Steuer-und-Vorsteuer/Paragraf-15/ae-15-8.html)),
    - in einer Voranmeldung nach dem Stichtag mit [Werte von Hand ändern](umsatzsteuer-abgeben.md#werte-von-hand-ändern), für eine Zeit davor als Berichtigung,
    - in der Umsatzsteuererklärung des Jahres, die Haben ohne diesen Betrag rechnet: Gib sie dann in [Mein ELSTER](elster-mein-elster.md#über-mein-elster) ab.
- Warst du am Belegdatum regelbesteuert, am Tag der Leistung aber Kleinunternehmer, zieht Haben keine Vorsteuer ab, etwa bei einer Rechnung nach dem Wechsel zur Regelbesteuerung für eine Leistung davor oder bei einer Rechnung vor dem Wechsel zum Kleinunternehmer für eine Leistung danach.

    Das alte Programm hat sie angemeldet, darauf weist die Notiz am Beleg hin. Berichtige die Voranmeldung, in der sie steht.
- Hast du auf eine Rechnung, deren Leistung erst nach dem Wechsel lag, schon vor dem Wechsel gezahlt, kläre sie mit der Steuerberatung: Für das Gezahlte gilt statt Nachtragen oder Berichtigen nur [§ 15a UStG](https://www.gesetze-im-internet.de/ustg_1980/__15a.html) zum Tag des Wechsels ([amtlicher UStAE, Abschnitt 15.3 Abs. 2, Stand 13.11.2026](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile&v=44#page=615)).

„Ohne Vorsteuerabzug“ nimmt Haben wie beim Buchen aus den Firmendaten beim Übernehmen; steuerlich zählt auch dafür der Stand am Tag der Leistung ([UStAE 15.12 Abs. 2](https://usth.bundesfinanzministerium.de/usth/2024/A-Umsatzsteuergesetz/IV-Steuer-und-Vorsteuer/Paragraf-15/ae-15-12.html)).

Hat sich die Einstellung bis zur Übernahme geändert, oder der Kleinunternehmer-Stand mit dem Umzug und Haben kennt den Stand davor nicht (etwa beim Wechsel zum Kleinunternehmer), gibst du die Anlage EÜR in [Mein ELSTER](elster-mein-elster.md#über-mein-elster) ab und setzt dort die Steuer dieser Belege um:

- Leistung aus der Zeit als Kleinunternehmer oder ohne Vorsteuerabzug: von den gezahlten Vorsteuerbeträgen in die Kategorie, Einfuhrumsatzsteuer zu „Sonstiger Aufwand“.
- Leistung aus der Zeit mit Vorsteuerabzug: aus der Kategorie zu den gezahlten Vorsteuerbeträgen.

Zahlungen nach dem Stichtag zählen in EÜR und Voranmeldung von Haben: In der EÜR zählt der Zufluss ([§ 11 Abs. 1 EStG](https://www.gesetze-im-internet.de/estg/__11.html)), bei Ist-Versteuerung entsteht die Umsatzsteuer mit der Vereinnahmung ([§ 13 Abs. 1 Nr. 1 Buchst. b UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html)).

Die Buchung gegen 9000 berührt die EÜR nicht.
