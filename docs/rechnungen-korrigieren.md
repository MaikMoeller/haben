---
title: "Rechnung stornieren, korrigieren, ausbuchen"
description: >-
  Festgeschriebene Rechnungen in Haben korrigieren: Storno, Rechnungskorrektur, Ersatzrechnung,
  Umsatzsteuer bei schon bezahlten Rechnungen, Rest ausbuchen und Verrechnen ohne Zahlung.
---

# Rechnung stornieren, korrigieren, ausbuchen

Eine festgeschriebene [Rechnung](rechnungen.md) änderst du nicht, du stellst einen neuen Beleg aus oder buchst den Rest aus. Das geht auf der Detailseite der Rechnung.

## Storno und Rechnungskorrektur

Im Abschnitt **Korrigieren**:

| | Stornieren | Rechnungskorrektur anlegen |
| --- | --- | --- |
| Zweck | Hebt die Rechnung vollständig auf. | Mindert den Betrag. |
| Ergebnis | Stornorechnung mit umgekehrten Vorzeichen, sofort festgeschrieben und gebucht. Festgeschriebene Korrekturen der Rechnung bekommen je ein eigenes Storno. Das Storno einer Schlussrechnung oder Anzahlungsanforderung bei GmbH und UG bucht nichts ([Abschlags- und Schlussrechnung](rechnungen.md#abschlags--und-schlussrechnung)). | Entwurf mit umgekehrten Vorzeichen, den du auf die Minderung kürzt. Die Abzüge einer Schlussrechnung bleiben auf der ursprünglichen Rechnung. |
| Bestätigung | Im Dialog **Stornieren**. | Festschreiben wie bei einer Rechnung. |
| Bedingung | – | Der Betrag bleibt negativ. Die Korrekturen zusammen dürfen eine unbezahlte Rechnung nicht ganz aufheben, dafür nimmst du das Storno. Bei einer Schlussrechnung darfst du eine Korrektur über den gesamten Rest festschreiben. Ist ein Teil [ausgebucht](#ausbuchen), mindern Korrekturen die Rechnung höchstens bis auf diesen Teil. Für mehr hebst du zuerst die Ausbuchung auf. |

**Rechnungskorrektur anlegen** übernimmt alle Leistungen mit umgekehrten Vorzeichen. Möchtest du nur einzelne Leistungen mindern, öffne den Pfeil daneben und wähle **Positionen auswählen**. Markiere die betroffenen Leistungen und klicke auf **Entwurf anlegen**. Menge und Preis kannst du im Entwurf ändern.

Der Prozentsatz eines Gesamtrabatts bleibt gleich. Einen festen Gesamtrabatt übernimmt Haben anteilig. Würde beim Runden ein Cent den Steuersatz wechseln, fasst Haben den Anteil mit dem bisherigen Positionsrabatt als festen Betrag zusammen. Änderst du danach Menge oder Preis, prüfe auch diesen Betrag.

Bei einer **Schlussrechnung** findest du unter dem Pfeil auch **Gesamten Restbetrag korrigieren**. Für jeden Steuersatz mit einem Restbetrag bekommst du eine bearbeitbare Position. Rabatte, Abschläge und bisherige festgeschriebene Korrekturen sind schon abgezogen. Von 1.000 € brutto bleiben nach 300 € Abschlag und 100 € Korrektur noch 600 €. Der Entwurf lautet auf −600 €, auch wenn der Kunde schon bezahlt hat.

Für den gesonderten Ausweis von Arbeitskosten wähle einzelne Positionen. Bei der Restkorrektur trennst und markierst du die Arbeitskosten selbst im Entwurf.

Bei Kostenstellen auf der Schlussrechnung oder einer festgeschriebenen Korrektur wähle **Positionen auswählen**. Der Entwurf übernimmt die Zuordnungen der ausgewählten Leistungen. Prüfe die Restbeträge und Kostenstellen im Entwurf.

Unter den Summen siehst du, wie viel nach diesem Entwurf brutto bleibt. Weder netto noch brutto darf der Rechnungsbetrag unter null fallen. Ist der Rest bereits null, ein Teil ausgebucht oder sind Kostenstellen zugeordnet, zeigt Haben am Pfeil, warum du den gesamten Rest nicht übernehmen kannst.

Weist Haben auf einen älteren Entwurf mit übernommenen Abschlägen hin, bleiben diese beim Speichern erhalten. Für eine Teilkorrektur legst du am besten von der Schlussrechnung aus eine neue Korrektur an.

Für beide gilt:

- Sie bekommen eine eigene Nummer aus demselben Nummernkreis und das heutige Datum.
- Sie gehen an die Anschrift der ursprünglichen Rechnung und übernehmen Umsatzsteuer-Behandlung, USt-IdNr. des Kunden, Hinweis, Preismodus, Kurs, Sprache und [Bestell-, Auftrags- und Lieferscheinnummer](rechnungen.md#bestellnummer-auftrag-und-lieferschein).
- PDF und E-Rechnung verweisen auf die ursprüngliche Rechnung („zur Rechnung 2026-034 vom …“); in der E-Rechnung sind sie eine Gutschrift.
- Eine stornierte Rechnung lässt sich nicht noch einmal stornieren oder korrigieren, Storno und Korrektur selbst nicht weiter korrigieren.
- Ausgebuchte oder verrechnete Rechnungen stornierst du erst, wenn du [Ausbuchung](#ausbuchen) bzw. [Verrechnung](#verrechnen-ohne-zahlung) aufgehoben hast.
- Die Korrektur übernimmt die [Anhänge](rechnungen.md#zusätzliche-anhänge) der Rechnung; Storno, Kopie und Ersatzrechnung übernehmen keine.

Auf dem Storno steht „Die ursprüngliche Rechnung wird storniert.“, ohne Kundensaldo und ohne Zusage einer Auszahlung. Die ursprüngliche Rechnung zeigt unter **Korrekturen** alle Stornos und Korrekturen, eine stornierte Rechnung zusätzlich einen roten Hinweis.

Im Bankabgleich ist eine stornierte Rechnung nicht mehr offen. Eine Korrektur, oder ein Storno einer schon bezahlten Rechnung, steht dort als offener Posten mit negativem Betrag, dem du die Rückzahlung an den Kunden zuordnest.

**Umsatzsteuer der Korrektur:** Haben rechnet sie aus dem Gesamtstand je Steuersatz, nicht aus dem Netto der Korrektur allein, damit nach jeder Korrektur genau die Steuer auf dem geminderten Entgelt steht ([§ 17 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html), [Abschn. 14.5 Abs. 20 UStAE](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile&v=57)). Die Steuer einer Korrektur kann deshalb um einen Cent von ihrem Netto × Satz abweichen, beim Festschreiben auch vom Entwurf:

| | Netto | USt 19 % | Stand danach (Netto / USt) |
| --- | --- | --- | --- |
| Rechnung | 100,00 | 19,00 | 100,00 / 19,00 |
| Korrektur A | −0,50 | −0,09 | 99,50 / 18,91 |
| Korrektur B | −99,50 | −18,91 | 0,00 / 0,00 |

Ein Storno nimmt jeden Beleg genau mit den Beträgen zurück, die auf ihm stehen.

### Rechnung für dieselbe Leistung austauschen

Ändert sich nur der Beleg, nicht die Leistung oder das Entgelt, stornierst du die Rechnung und wählst auf ihrer Seite **Ersatzrechnung erstellen**. Kunde, Leistungszeitraum, Währung, Steuerbehandlung und Beträge je Steuersatz müssen gleich bleiben, bei einer Rechnung zur Auftragsbestätigung oder aus Lieferscheinen auch deren Positionen und Mengen. Bei zugeordneten Positionen prüft Haben die Erlöse auch je Steuersatz und Kombination aus KOST1 und KOST2. Eine Entgeltänderung ist eine Rechnungskorrektur.

Ist auf dem Storno schon etwas erstattet oder verrechnet, lehnt Haben den Austausch ab, ebenso wenn die Leistung seit dem Storno über die [Auftragsbestätigung](angebote.md#ersatzrechnung-zur-auftragsbestätigung) oder aus einem [Lieferschein](angebote.md#rechnung-aus-lieferscheinen) neu berechnet ist oder ihr Lieferschein nicht mehr gilt.

Ob der Kunde [Privatkunde in einem anderen EU-Land](rechnungen-umsatzsteuer.md#privatkunden-in-anderen-eu-ländern) ist, darfst du an der Ersatzrechnung nachholen.

Der neue Beleg verweist auf den Vorgänger; die Umsatzsteuer wird einmal erfasst, und bisherige Zahlungen zählen auf den offenen Betrag der Ersatzrechnung. Das Storno begründet dann keine Erstattung. Den Austausch eines Stornos aus einem abgeschlossenen Jahr klärst du im Abschluss dieses Jahres.

### Bereits bezahlte Rechnung

Storno und Rechnungskorrektur mindern die Umsatzsteuer auf schon vereinnahmtes Entgelt erst mit der Rückzahlung an den Kunden, bei Soll wie bei Ist ([UStAE 17.1 Abs. 2 Satz 3 und Abs. 8 Satz 5](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf), [§ 17 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html)). Bei steuerfreien Umsätzen und Ausfuhrlieferungen gilt das ebenso für Kz 48 und 43; Anzahlungsrechnungen laufen über den [Anzahlungsweg](rechnungen.md#abschlags--und-schlussrechnung).

- Zurückgehalten wird nur die Überzahlung, also was mehr bezahlt ist als das geminderte Entgelt. Den unbezahlten Teil mindert die Korrektur bei Soll in ihrem eigenen Monat.
- Ordne die Rückzahlung im Bankabgleich dem Storno oder der Korrektur zu; bei Raten zählt jede im Monat ihrer Zahlung. Eine [Verrechnung](#verrechnen-ohne-zahlung) ist keine Rückzahlung.
- Bei Soll bucht Haben die Minderung auf die Überzahlung am Tag der Korrektur auf „Umsatzsteuer nicht fällig“ und erst mit der Rückzahlung auf „Umsatzsteuer“.

Beispiel (Soll): Rechnung 1.190 €, bezahlt 1.100 €, im Juni Korrektur über 119 €. Im Juni mindern sich 75,63 € netto und 14,37 € Steuer; die 29 € Überzahlung bleiben besteuert, bis du sie im Juli zurückzahlst (24,37 € und 4,63 €).

## Ausbuchen

Ist eine festgeschriebene Rechnung noch offen, steht auf ihrer Seite **Rest ausbuchen** mit dem offenen Betrag. Dort buchst du einen Rest aus, den du nicht mehr bekommst: **Forderungsausfall** (uneinbringlich, etwa bei Insolvenz) oder **Skonto gewährt**, mit Datum und Betrag. Haben mindert Erlöse und Umsatzsteuer anteilig je Steuersatz (§ 17 UStG) und bucht

| Konto SKR03 | Konto SKR04 | Soll | Haben |
| --- | --- | ---: | ---: |
| 8730 Gewährte Skonti bzw. 2400 Forderungsverluste | 4730 bzw. 6930 | netto | |
| Umsatzsteuer (bei Ist: nicht fällig) | | Steuer | |
| 1400 Forderungen | 1200 Forderungen | | brutto |

- Bei Soll mindert die Ausbuchung die Voranmeldung des Monats, in dem du ausbuchst; bei Ist zählt ohnehin nur, was bezahlt wurde.
- Ausbuchungen stehen unter **Ausbuchungen** und lassen sich dort aufheben. Eine Ausbuchung zusammen mit einer Zahlung im Bankabgleich hebst du dort mit der Zuordnung auf, eine mit einer Bareinnahme mit deren Storno im Kassenbuch.
- Zahlt der Kunde später doch, hebst du die Ausbuchung auf und ordnest die Zahlung zu. Haben bucht die Aufhebung am Tag, an dem du sie vornimmst; bei Soll ist die Steuer im Monat des Zahlungseingangs zu berichtigen (§ 17 Abs. 2 Nr. 1 Satz 2 UStG). Hebe die Ausbuchung deshalb im Monat der Zahlung auf.
- Stornorechnungen lassen sich nicht ausbuchen.
- Hat sich der ausbuchbare Betrag inzwischen geändert, etwa in einem zweiten Tab, lehnt Haben **Ausbuchen** ab und nennt den neuen.

**Offene Korrektur:** Steht eine festgeschriebene Korrektur noch offen (nicht erstattet, nicht verrechnet), lässt sich höchstens der offene Betrag abzüglich der Korrektur ausbuchen, denn die Korrektur hat das Entgelt schon gemindert (§ 17 Abs. 1 und Abs. 2 Nr. 1 UStG). Beispiel: Rechnung 119,00 €, offene Korrektur −11,90 €, ausbuchbar 107,10 €; **Rest ausbuchen** zeigt dann „Nach Korrekturen“. Danach verrechnest du Rechnung und Korrektur. Gleicht die Korrektur den Rest ganz aus, verrechnest du nur. Den Fall im Bankabgleich beschreibt [Rest ausbuchen im Bankabgleich](bank.md#rest-ausbuchen-skonto-und-forderungsausfall).

## Verrechnen ohne Zahlung

Eine offene Rechnung und eine offene Korrektur zu ihr gleichst du ohne Geldfluss gegeneinander aus: im Abschnitt **Verrechnung** mit **Mit der Korrektur verrechnen**, mit Korrektur, Datum, Betrag und Grund. Offen ist danach nur der Rest der Rechnung, die Korrektur ist erledigt.

- Verrechnet wird höchstens bis zum offenen Rest der Rechnung. Eine einzelne Korrektur über den vollen Betrag einer noch unbezahlten Rechnung kannst du nicht verrechnen. Das gilt auch bei einer Schlussrechnung. Willst du die Rechnung ganz aufheben, nimmst du das Storno.
- Das Datum ist der Tag der Aufrechnung: nicht vor dem jüngeren der beiden Belege und nicht in der Zukunft.
- Beide Belege müssen festgeschrieben sein; Rechnungen in Fremdwährung verrechnet Haben nicht.

Gebucht wird je Seite eine Buchung über das Verrechnungskonto, das danach auf null steht:

| Seite | Soll | Haben |
| --- | --- | --- |
| Rechnung | 1590 Verrechnungskonto (SKR04 1370) | 1400 Forderungen (SKR04 1200) |
| Korrektur | 1400 Forderungen (SKR04 1200) | 1590 Verrechnungskonto (SKR04 1370) |

Die Verrechnung trägt keine eigene Umsatzsteuer: Die Minderung hängt an der Korrektur (§ 17 Abs. 1 UStG). In der EÜR ist sie kein Zufluss (§ 11 EStG); in offenen Posten und Mahnwesen zählt sie wie eine Zahlung. Aufgehoben wird im selben Abschnitt mit Datum und Grund, gebucht am Tag der Aufhebung.
