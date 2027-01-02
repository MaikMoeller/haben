---
title: "Storno aus dem Fremdsystem übernehmen"
description: >-
  Storno oder Rechnungskorrektur eines anderen Programms nach Haben übernehmen, auch zu Rechnungen aus der Zeit vor dem Start in Haben.
---

# Storno und Korrektur übernehmen

So übernimmst du Minderungen zu Rechnungen, die [aus einem anderen Programm](rechnungen-fremdsystem.md) stammen.

## Storno und Korrektur aus dem Fremdsystem

Storniert oder korrigiert das andere Programm eine hier übernommene Rechnung, übernimmst du das Storno oder die Rechnungskorrektur auf demselben Weg.

Es muss eine E-Rechnung sein (im PDF oder als XML), die die Rechnung als vorausgegangene Rechnung nennt (BT-25; ein Datum in BT-26 muss zu ihr passen).

Hebt die Datei Netto und Steuer je Satz der Rechnung genau auf, ihren [Rundungsbetrag](rechnungen-fremdsystem.md#rundungsbetrag) eingerechnet, ist sie ein Storno, sonst eine Korrektur. Bei einer früher ohne Rundungsbetrag übernommenen Rechnung zählt er dabei nicht mit.

Vor dem Übernehmen fragt Haben mit Nummer, betroffener Rechnung, Kunde und Betrag nach.

- **Storno übernehmen:** Ist die Rechnung schon storniert, korrigiert, teilweise ausgebucht oder verrechnet, lehnt Haben ab; nach einer Korrektur stornierst du sie in Haben.
- **Korrektur übernehmen:** Die Datei mindert die Rechnung, auch nach einer früheren Korrektur. Haben zeigt Netto und Steuer je Satz und den Betrag der Rechnung vorher und danach.

    Netto und Steuer je Satz rechnet Haben aus dem Gesamtstand der Rechnung wie bei einer eigenen Korrektur, ohne die Rundungsbeträge der Rechnung und früherer Korrekturen; weicht die Datei davon ab, lehnt Haben ab. Ihr eigener Rundungsbetrag kommt danach dazu.

### Buchung

Haben bucht sie zu ihrem Datum wie ein eigenes [Storno oder eine eigene Korrektur](rechnungen-korrigieren.md#storno-und-rechnungskorrektur) ([§ 17 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html)); Nummer und Original bleiben wie im Fremdsystem, bis auf [unsichtbare Zeichen in der Nummer](rechnungen-fremdsystem.md#nummer). Beide übernehmen die Kostenstellen der Rechnung, auch inzwischen archivierte.

War die Rechnung schon bezahlt, mindert die Umsatzsteuer auf die Überzahlung erst die Rückzahlung, die du im Bankabgleich zuordnest ([Bereits bezahlte Rechnung](rechnungen-korrigieren.md#bereits-bezahlte-rechnung)).

### Korrektur, die den Rest aufhebt

Hebt eine Korrektur zusammen mit früheren eine Rechnung ganz auf, auf die nichts gezahlt oder ausgebucht ist, übernimmst du sie wie jede andere. Haben [verrechnet](rechnungen-verrechnen.md) die Rechnung dabei mit den offenen Korrekturen, zum Datum des jüngsten der Belege, nach einer früheren Zahlung, Ausbuchung oder Verrechnung oder deren Rücknahme frühestens zu diesem Tag. Das Formular und die Rückfrage sagen das vorher, **So wird gebucht** zeigt die Buchungen.

Das gilt nicht für Schlussrechnungen und schon als bezahlt angelegte Rechnungen. Die Rechnung steht danach als **Aufgehoben** in der Liste, Rechnung und Korrekturen sind erledigt und es wird nicht gemahnt. Hebst du eine dieser Verrechnungen auf, ist die Rechnung wieder offen.

Ist auf die Rechnung schon etwas gezahlt, verrechnet Haben nichts. Nach einer Teilzahlung [verrechnest](rechnungen-verrechnen.md) du den offenen Rest selbst und zahlst das Gezahlte zurück; eine voll bezahlte Rechnung erstattest du.

### Wann Haben eine Korrektur ablehnt

Die Korrektur folgt der Steuerbehandlung der Rechnung, auch nach einem Wechsel zur Regelbesteuerung oder zum Kleinunternehmer ([Umsatzsteuer der Rechnung](rechnungen-kleinunternehmer.md#korrektur-nach-dem-wechsel)). Haben lehnt ab, wenn

- ihre Steuerkategorie nicht zur Behandlung der Rechnung passt oder sie einen Satz mindert, den die Rechnung nicht hat,
- sie einen Betrag erhöht (eine Nachberechnung ist eine neue Rechnung) oder älter als die Rechnung ist,
- sie die Rechnung unter 0 oder unter einen als Forderungsausfall ausgebuchten Teil mindert,
- sie den Rest einer unbezahlten Rechnung [aufhebt](#korrektur-die-den-rest-aufhebt), dabei aber nicht alles auf 0 aufgeht, etwa weil der Bruttobetrag bei mehreren Steuersätzen um Cents abweicht: Das ist ein Storno; storniere die Rechnung in Haben,
- sie den Rest aufhebt und der Tag der Verrechnung in der Zukunft liegt: Übernimm sie ab diesem Tag,
- die Rechnung storniert ist.

## Storno oder Korrektur zu einer Rechnung vor dem Start

Mindert das andere Programm nach dem Start in Haben eine Rechnung, die noch in den alten Büchern steht, übernimmst du das Storno oder die Rechnungskorrektur ebenso, voll oder teilweise.

- **Start** ist der Tag nach dem [Stichtag](umzug-offene-posten.md#stichtag), sobald er feststeht, sonst der Tag der ersten Buchung in Haben.
- **Datei:** eine E-Rechnung im PDF oder als XML, die die Rechnung mit Nummer und Datum nennt (BT-25, BT-26).
- **Daten:** Das Datum der Rechnung liegt vor dem Start, das der Korrektur nicht.

Haben fragt, ob die Rechnung im alten Programm bezahlt war, und vor dem Übernehmen oder Ablegen noch einmal nach.

### Ja, bezahlt

**Storno oder Korrektur übernehmen** legt die Korrektur mit Nummer und Original aus dem Fremdsystem an und bucht sie. Bei einer berichtigten Rechnung (Typ 384) heißt der Knopf **Korrektur übernehmen**.

Die Rückzahlung an den Kunden ordnest du ihr im Bankabgleich zu. Erst sie mindert die Umsatzsteuer, bei Soll wie bei Ist ([Bereits bezahlte Rechnung](rechnungen-korrigieren.md#bereits-bezahlte-rechnung)).

### Nein, noch offen

**Im Archiv ablegen** legt das Original unter **Sonstiges** ab; Haben bucht nichts. Die Forderung buchst du im alten Programm aus.

Galt im Jahr der Leistung Soll, mindert die Korrektur die Umsatzsteuer im Zeitraum ihres Datums ([§ 17 Abs. 1 Satz 8 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html)):

- **Voranmeldung:** Haben nennt sie, Monat oder Quartal nach deinem [Voranmeldungszeitraum](umsatzsteuer-zeitraum.md#voranmeldungszeitraum), und die Minderung je Kennzahl. Um sie änderst du dort die berechneten Werte mit [Werte von Hand ändern](umsatzsteuer-abgeben.md#werte-von-hand-ändern). Gibst du keine Voranmeldung ab, nennt Haben nur die Umsatzsteuererklärung.
- **Umsatzsteuererklärung:** Haben rechnet sie aus den Buchungen, ohne diese Minderung ([Umsatzsteuererklärung](jahreserklaerung-umsatzsteuer.md#umsatzsteuererklärung)). Du gibst sie [über Mein ELSTER](elster-mein-elster.md#über-mein-elster) mit der Minderung ab und [vermerkst die Abgabe](elster-vermerken.md#abgabe-außerhalb-von-haben-vermerken) in Haben.
- **Archiv:** Die Notiz am Original nennt Voranmeldung und Umsatzsteuererklärung, ohne Beträge.

### Steuer

Die Steuer folgt der Rechnung:

- **Damals Kleinunternehmer:** Lag ihre Leistung in deiner Zeit als Kleinunternehmer, bleibt die Korrektur nach § 19 UStG, auch nach dem [Wechsel zur Regelbesteuerung](einrichtung-kleinunternehmer.md#wechsel-zur-regelbesteuerung) ([Abschn. 19.7 Abs. 3 UStAE](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-03-18-sonderregelung-kleinunternehmer.pdf?__blob=publicationFile&v=3)).
- **Jetzt Kleinunternehmer:** Lag sie in einem Jahr vor dem [Wechsel zum Kleinunternehmer](einrichtung-kleinunternehmer.md#wechsel-zum-kleinunternehmer), mindert sie die Umsatzsteuer ([Abschn. 19.7 Abs. 8 UStAE](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-03-18-sonderregelung-kleinunternehmer.pdf?__blob=publicationFile&v=3)).

Tag der Leistung ist das Ende des Leistungszeitraums der E-Rechnung, sonst das Datum der Rechnung. Korrekturen zu Rechnungen vor dem Start tragen keine Kostenstelle.

### Wann Haben ablehnt

Haben lehnt ab und nennt den Grund statt der Frage, wenn

- die Nummer in Haben schon vergeben ist oder in Haben noch nichts gebucht ist,
- die E-Rechnung mehr als eine Rechnung nennt, den Betrag erhöht (eine Nachberechnung ist eine neue Rechnung) oder nicht auf Euro lautet,
- sie andere Sätze als 0, 7 und 19 % oder andere Kategorien als S, Z und E trägt,
- Kategorie und Satz nicht zusammenpassen (S mit Steuersatz, Z und E mit 0 %),
- die Beträge je Satz nicht den Gesamtbetrag ergeben,
- Firmendaten oder Steuer dagegen sprechen, etwa § 19 für eine Leistung nach dem Wechsel zur Regelbesteuerung.

Liegt die Rechnung schon in Haben, etwa als [offener Posten aus dem Umzug](umzug-offene-posten.md#schritt-3-offene-posten-übernehmen), erstellst du die [Rechnungskorrektur](rechnungen-korrigieren.md#storno-und-rechnungskorrektur) dort.
