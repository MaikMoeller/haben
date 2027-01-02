---
title: "Abgleich im Journal: was Haben prüft"
description: >-
  Der Abgleich prüft Rechnungen, Voranmeldungen, ZM, Bank und EÜR gegen das Journal. Was verglichen wird,
  was nicht, und wo du Abweichungen siehst.
---

# Abgleich im Journal

Voranmeldung und EÜR rechnen aus dem Journal. Der Abgleich rechnet sie nicht ein zweites Mal aus Rechnungen, Belegen und Zahlungen. Er prüft gespeicherte Daten gegen das Journal und das Journal in sich.

Eine Abweichung heißt: Eine Buchung passt nicht zu ihrem Beleg, zur gesendeten Anmeldung oder zum Kontoauszug, oder jemand hat Daten an Haben vorbei geändert.

## Wo der Abgleich erscheint

- unter **Einstellungen › Prüfung und Betrieb › Änderungsprotokoll prüfen**,
- in der wöchentlichen Mail mit dem [Prüfwert](buchhaltung-siegel.md#prüfwert-außerhalb-des-servers),
- in der [Vorprüfung](umsatzsteuer-abgeben.md#vorprüfung) der Voranmeldung: die Verprobung des Zeitraums und die gesendete ZM seines Quartals.

> [!IMPORTANT]
> Eine Abweichung ist kein Beweis für eine Manipulation, aber ein Widerspruch in den Büchern. Kläre ihn, bevor du die Voranmeldung sendest.

## Umsatzsteuer-Verprobung

Sie läuft je Monat. Je Buchung vergleicht Haben die Steuer auf den Steuerkonten gegen Bemessungsgrundlage mal Satz aus Konto und [Steuerschlüssel](buchhaltung-steuerschluessel.md). Das gilt für Umsatz-, Erwerb- und Vorsteuer je Satz. Die Umsatzsteuer zählt bei Ist erst mit der Zahlung.

- **Rundung:** Ein Cent je Satz und Buchung gilt als Rundung.
- **Anteiliger Vorsteuerabzug** ([§ 15 Abs. 4 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html)): Die Vorsteuer darf nur nicht höher sein als Bemessungsgrundlage mal Satz, wenn die nicht abziehbaren Anteile die Lücke zur vollen Vorsteuer genau füllen.
- **Abweichende Vorsteuer eines Belegs:** Meist rundet der Lieferant je Position. Das ist ein Hinweis zum Prüfen, keine Abweichung (abziehbar ist nur die geschuldete Steuer, UStAE 15.2 Abs. 1).

## Gesendete Meldungen

### Voranmeldungen

Je Zeitraum vergleicht Haben die zuletzt gesendete Anmeldung (auch eine Berichtigung) gegen die Rechnung aus dem Journal. So fällt auf, wenn eine Buchung oder eine neue Version von Haben einen angemeldeten Zeitraum still verändert.

- **Alle Kennzahlen** außer [Kz 50](umsatzsteuer-kennzahlen.md#umsatzsteuer-kz-81-86-und-87), die schon in Kz 81, 86 und 87 steckt.
- **Überschriebene Werte:** Bei von Hand überschriebenen Werten zählen die beim Speichern berechneten.
- **Rundung:** Bei einem Vermerk mit Rundung zählt Kz 83 ohne sie ([Abgabe vermerken](elster-vermerken.md#abgabe-außerhalb-von-haben-vermerken)).
- **Ältere Anmeldungen** vergleicht der Abgleich so, wie Haben sie damals berechnet hat (etwa Kz 48 ohne die Umsätze als Kleinunternehmer).

### Jahreserklärungen

- **Übermittelt:** Je über Haben übermittelter Umsatzsteuererklärung und Anlage EÜR jede übermittelte Zahl gegen die Rechnung aus dem Journal. Vorauszahlungen und Abschlusszahlung bleiben außen vor, sie kommen aus den Voranmeldungen.
- **[Vermerkt](jahreserklaerung-vermerken.md#abgabe-außerhalb-von-haben-vermerken):** Jede beim Vermerk gerechnete Zahl, bei älteren Vermerken nur Gewinn bzw. Steuer.

So fällt auch eine Änderung an EÜR-Zeilen auf, die keine Voranmeldung berühren.

### Zusammenfassende Meldung

Geprüft wird jedes Quartal mit gesendeter oder [vermerkter](umsatzsteuer-zm.md#außerhalb-von-haben-abgegeben) [Zusammenfassender Meldung](umsatzsteuer-zm.md#zusammenfassende-meldung), bei [jährlicher Meldung](umsatzsteuer-zm.md#jährlich-bei-befreiung) das Kalenderjahr.

- **Verglichen wird** der Stand beim BZSt nach dem Vermerk und allen Meldungen gegen Kz 21 (sonstige Leistungen) und Kz 41 (Lieferungen) aus dem Journal, in vollen Euro.
- **Rundung:** Bis zu einem Euro je Zeile und Voranmeldung.

Die ZM rechnet aus den Rechnungen. Eine Lieferung, die dort nicht oder falsch steht, ist steuerpflichtig ([§ 4 Nr. 1 Buchst. b UStG](https://www.gesetze-im-internet.de/ustg_1980/__4.html), Anleitung zur Voranmeldung, Zeile 19).

## Rechnungen, Belege und Zahlungen

### Rechnung gegen Buchung

Je festgeschriebener Rechnung vergleicht Haben Netto und Umsatzsteuer laut Rechnung gegen die Erlös- und Steuerzeilen ihrer Buchung.

### Vorgang gegen Buchung

- **Beleg:** Je gebuchtem Beleg die Buchung Konto für Konto gegen die Zeilen, die Haben aus den Angaben des Belegs bucht.
- **Zahlung, Kasse, Pauschale:** Je Zuordnung im Bankabgleich, Zeile im Kassenbuch und Pauschale der Betrag gegen das Bank-, Kassen- bzw. Aufwandskonto.

### Zusätzlich bei Ist-Versteuerung

Auf eine ganz erledigte Rechnung steht auf „Umsatzsteuer nicht fällig“ nichts mehr. Ihre Zahlungen melden zusammen die Bemessungsgrundlagen der Rechnung (Kz 81, 86, 43, 48, 0 %).

So fällt auch ein Rest auf, den die Verprobung mit ihrer Toleranz nicht sieht.

### Bei Rechnungen mit Verrechnung

Bei Rechnungen mit [Verrechnung](rechnungen-verrechnen.md#verrechnen-ohne-zahlung) vergleicht Haben je Steuersatz und Monat die Umsatzsteuer:

- die, die Haben für [Anzahlungen](buchhaltung-anzahlungen.md), für Rechnungen mit Leistungsdatum und bis zu einer Rückzahlung gesondert bucht,
- gegen die, die Haben aus Zahlungen, Korrekturen und Verrechnungen rechnet.

In diesen Fällen kommt ein Vergleich dazu:

- Hat eine ältere Version nach der Verrechnung Zahlungen ohne den neuen Steuersatz der Korrektur gebucht: bei Ist je Steuersatz das Entgelt aller Zahlungen des Jahres.
- Hat eine ältere Version Skonto oder einen Forderungsausfall [nach einer Korrektur](rechnungen-ausbuchen.md#rest-ausbuchen) falsch auf die Steuersätze verteilt: bei Soll das Entgelt aller Ausbuchungen.

    Bis zu einem Cent je Ausbuchung ist Rundung.

Ist ein abgeschlossenes Jahr erst [im offenen berichtigt](rechnungen-verrechnen.md#abgeschlossenes-jahr), bleibt die Abweichung im alten Jahr genannt.

## Bank

Je Bankkonto rechnet Haben vom Anfangssaldo des ersten Kontoauszugs mit Salden. Dazu kommen die im Journal gebuchten Zahlungen und der noch offene Teil der Umsätze bis zum Ende des letzten Auszugs mit Salden. Das Ergebnis vergleicht Haben mit dessen Endsaldo.

Bei [FinTS](bank-abruf.md#ab-welchem-tag) zählt für den Beginn der erste Buchungstag des Abrufs. Bei übersprungenen Dubletten kennt Haben nur die Anzahl. Es berücksichtigt entsprechend viele der jüngsten damals schon bekannten Umsätze im Zeitraum. Ein reiner Endsaldo ohne Buchungen dient erst ab dem Folgetag als Anfangssaldo.

Ältere Umsätze, die du per CSV nachholst, stecken schon im Anfangssaldo. Hat die Datei eigene Salden, kann der Abgleich mit ihr beginnen. Auch bei früheren Abrufen bleiben Zuordnungen und Buchungen unverändert.

Umsätze von Hand in diesem Zeitraum zählen mit. Ein als Umsatz eingetragener Kontostand zählt deshalb doppelt ([Anfangsbestand](bank-von-hand.md#anfangsbestand)).

## EÜR, je Jahr

### Anlagen und Privatnutzung

Verglichen werden gegen das Anlagenverzeichnis und die [gemieteten und geleasten Fahrzeuge](anlagen-leasing.md#gemietete-und-geleaste-fahrzeuge):

- AfA, GWG, Sammelposten, Restbuchwert und Entnahme von Anlagen,
- private Nutzung von Firmenwagen und Fahrrädern und die Umsatzsteuer darauf.

Das geschieht, sobald AfA und Privatnutzung des Jahres gebucht sind.

### Gewinn nach der DATEV-Formel

Im Einzelunternehmen und in der GbR vergleicht Haben den Gewinn nach der DATEV-Formel gegen den Gewinn aus den Zeilen der EÜR. Die Formel nimmt den negativen Saldo:

- der Erfolgskonten,
- der [Umsatz- und Vorsteuerkonten und der Konten, über die die Umsatzsteuer mit dem Finanzamt verrechnet wird](umsatzsteuer-rundung.md#umbuchung-der-steuerkonten-im-abschluss),
- der Forderungen und Verbindlichkeiten im Jahr.

Dazu kommen die nicht abziehbaren Beträge.

Ohne Buchungen eines übernommenen [Saldenvortrags](auswertungen-uebernahme.md#saldenvortrag-im-übernommenen-journal). Zahlung und nachgebuchter Erlös einer vorgetragenen Rechnung zählen zusammen einmal.

### Übernommene Buchungen ohne Zeile der EÜR

Je Jahr prüft Haben Buchungen aus dem [Datenimport](belegimport.md#zahlungen-journal-und-eür) auf Erfolgskonten ohne Zeile der EÜR. Ausbuchungen mit Skonto oder Forderungsverlust zählen nicht dazu.

- **Einzelunternehmen und GbR:** Je Buchung und Konto steht der Betrag mit der Quellbuchung als Abweichung gegen null, denn er fehlt in der EÜR.

    Derselbe Betrag weicht deshalb auch beim Gewinn nach der DATEV-Formel ab, bei Forderungen oder Verbindlichkeiten erst im Jahr der Zahlung.
- **GmbH und UG:** ein Hinweis mit den Konten, die in den Auswertungen als sonstige Einnahme bzw. Ausgabe zählen, und der Zahl ihrer Buchungen ([Konten ohne eigene Zeile](auswertungen-euer.md#konten-ohne-eigene-zeile)).

## Anzahlungsbestände

Forderungen und erhaltene Anzahlungen neuer Belegketten vergleicht Haben gegen die offenen Posten ([Anzahlungen vor Leistung](buchhaltung-anzahlungen.md)).

## Was nicht verglichen wird

### In der Verprobung

- **Anlagen und Fahrtenbuch:** Buchungen des Anlagenverzeichnisses und der Privatanteil laut Fahrtenbuch. Dort weicht die Bemessungsgrundlage der Umsatzsteuer auf die Privatnutzung oft von der Entnahme ab.

    Das ist etwa bei Hybrid- und Elektroautos so; die Erlöszeile trägt dann keinen Steuerschlüssel.
- **§ 13b, [eigener Steuersatz](belege-betraege.md#eigener-steuersatz) und Einfuhrumsatzsteuer:** Die Schlüssel bei § 13b und `VStAndere` nennen keinen Satz, der Bescheid des Zolls keine Bemessungsgrundlage.

    Beides prüft „Vorgang gegen Buchung“ gegen die Beträge des Belegs.
- **Zwischenkonto** (SKR03 1548, SKR04 1434) in der Verprobung der Vorsteuer: Buchungen mit diesem Konto lässt sie aus. Siehe [Zwischenkonto](#zwischenkonto).
- **[Umbuchung der Steuerkonten im Abschluss](umsatzsteuer-rundung.md#umbuchung-der-steuerkonten-im-abschluss):** Sie meldet keinen Umsatz, die Steuer darin hat keine Bemessungsgrundlage.

### Zwischenkonto

Das Zwischenkonto gehört zu:

- einer [Gutschrift „erstattet bereits Bezahltes“](belege-buchen.md#gutschrift-für-schon-bezahltes),
- einem Beleg mit Leistungsdatum nach dem Belegdatum ([Vorsteuer (Kz 66)](umsatzsteuer-vorsteuer.md#vorsteuer-kz-66)), auch mit Vorsteuer nach § 13b ([§ 13b als Leistungsempfänger](umsatzsteuer-vorsteuer.md#-13b-als-leistungsempfänger)).

### Bei Rechnung und Vorgang gegen Buchung

Nicht verglichen werden Abschlags- und Schlussrechnungen, Rechnungen im Bilanzverfahren sowie aus Lexware Office übernommene Rechnungen und Belege. Ihre Buchungen rechnen Anzahlungen gegen bzw. stehen gegen den Saldenvortrag.

Bei erledigten Ist-Rechnungen außerdem nicht:

- Rechnungen mit Korrektur oder Verrechnung,
- Zuordnungen auf privaten Konten und Kassenzeilen aus dem Datenimport,
- Belege, die die heutige Buchungslogik nicht mehr annimmt (eine später verschärfte Regel).

Bei Verrechnung vergleicht der Abgleich davon nur, was unter [Bei Rechnungen mit Verrechnung](#bei-rechnungen-mit-verrechnung) steht. Bei Rechnungen aus Lexware Office vergleicht er auch die fällige Umsatzsteuer nicht.

### Bank, Eröffnungen und Altbefunde

- **Bank:** private, ausgeschlossene Bankkonten und Zahlungsdienstleister sowie Auszüge und Abrufe ohne Salden (manche CSV, manche Banken über FinTS, die API von Vivid).
- **Eröffnungen:** Was eine Eröffnung (etwa aus dem DATEV-Stapel) auf Umsatz- und Vorsteuer vorträgt, ist schon angemeldet. Die bisherige Buchhaltung hat es gemeldet; es gehört nicht zum Januar.
- **Befunde beim [Update auf das Journal](installation-updates.md#update-auf-das-journal):** Genau die übernommenen meldet der Abgleich nicht wieder und sagt das als Hinweis. Jede neue Abweichung im selben Jahr meldet er.
