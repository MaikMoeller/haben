---
title: "Rechnung stornieren oder korrigieren"
description: >-
  Festgeschriebene Rechnungen korrigieren: Storno, Rechnungskorrektur, Ersatzrechnung und was mit der Umsatzsteuer bei schon bezahlten Rechnungen passiert.
---

# Rechnung stornieren und korrigieren

Eine festgeschriebene [Rechnung](rechnungen.md) änderst du nicht, du stellst auf ihrer Detailseite einen neuen Beleg aus.

Hast du eine Rechnung aus einem anderen Programm nur [falsch übernommen](rechnungen-fremdsystem.md#falsch-übernommen), nimmst du die Übernahme zurück.

Bekommst du einen Rest nicht mehr, [buchst du ihn aus](rechnungen-ausbuchen.md). Eine offene Korrektur kannst du [ohne Zahlung verrechnen](rechnungen-verrechnen.md).

## Storno und Rechnungskorrektur

Im Abschnitt **Korrigieren** der Rechnung wählst du zwischen beiden:

| | Stornieren | Rechnungskorrektur anlegen |
| --- | --- | --- |
| Zweck | Hebt die Rechnung vollständig auf. | Mindert den Betrag. |
| Ergebnis | [Stornorechnung](#ergebnis-beim-storno), sofort festgeschrieben und gebucht. | Entwurf mit umgekehrten Vorzeichen, den du auf die Minderung kürzt. |
| Bestätigung | Im Dialog **Stornieren**. | Festschreiben wie bei einer Rechnung. |
| Bedingung | – | [Betrag bleibt negativ](#bedingungen-der-korrektur). |

> [!WARNING]
> Das Storno ist sofort festgeschrieben. Es lässt sich nicht noch einmal stornieren oder korrigieren.

### Ergebnis beim Storno

Die Stornorechnung hat die umgekehrten Vorzeichen. Festgeschriebene Korrekturen der Rechnung bekommen je ein eigenes Storno. Das Storno einer Schlussrechnung oder Anzahlungsanforderung bei GmbH und UG bucht nichts ([Abschlags- und Schlussrechnung](rechnungen-abschlaege.md#schlussrechnung-ersetzen)).

### Bedingungen der Korrektur

- Der Betrag bleibt negativ.
- Die Korrekturen zusammen dürfen eine unbezahlte Rechnung nicht ganz aufheben, dafür nimmst du das Storno. Für Korrekturen aus einem Fremdsystem gilt [eine Ausnahme](rechnungen-fremdsystem-storno.md#korrektur-die-den-rest-aufhebt).
- Bei einer Schlussrechnung darfst du eine Korrektur über den gesamten Rest festschreiben. Die Abzüge bleiben auf der ursprünglichen Rechnung.
- Ist ein Teil [ausgebucht](rechnungen-ausbuchen.md), mindern Korrekturen die Rechnung höchstens bis auf diesen Teil. Für mehr hebst du zuerst die Ausbuchung auf.
- Nicht bei einer Rechnung mit [Kaution](rechnungen-positionen.md#kaution).

### Einzelne Leistungen mindern

**Rechnungskorrektur anlegen** übernimmt alle Leistungen mit umgekehrten Vorzeichen.

Möchtest du nur einzelne Leistungen mindern, öffne den Pfeil daneben und wähle **Positionen auswählen**. Markiere die betroffenen Leistungen und klicke auf **Entwurf anlegen**. Menge und Preis kannst du im Entwurf ändern.

Der Prozentsatz eines Gesamtrabatts bleibt gleich. Einen festen Gesamtrabatt übernimmt Haben anteilig.

Würde beim Runden ein Cent den Steuersatz wechseln, fasst Haben den Anteil mit dem bisherigen Positionsrabatt als festen Betrag zusammen. Änderst du danach Menge oder Preis, prüfe auch diesen Betrag.

### Restbetrag einer Schlussrechnung

Bei einer **Schlussrechnung** findest du unter dem Pfeil auch **Gesamten Restbetrag korrigieren**.

Für jeden Steuersatz mit einem Restbetrag bekommst du eine bearbeitbare Position. Rabatte, Abschläge und bisherige festgeschriebene Korrekturen sind schon abgezogen.

Von 1.000 € brutto bleiben nach 300 € Abschlag und 100 € Korrektur noch 600 €. Der Entwurf lautet auf −600 €, auch wenn der Kunde schon bezahlt hat.

Für den gesonderten Ausweis von Arbeitskosten wähle einzelne Positionen. Bei der Restkorrektur trennst und markierst du die Arbeitskosten selbst im Entwurf.

Bei Kostenstellen oder eigenen Erlöskonten auf der Schlussrechnung oder einer festgeschriebenen Korrektur wähle **Positionen auswählen**.

Der Entwurf übernimmt die Zuordnungen der ausgewählten Leistungen. Prüfe die Restbeträge und Zuordnungen im Entwurf.

Unter den Summen siehst du, wie viel nach diesem Entwurf brutto bleibt.

Weder netto noch brutto darf der Rechnungsbetrag unter null fallen. Ist der Rest bereits null, ein Teil ausgebucht oder sind Kostenstellen oder eigene Erlöskonten zugeordnet, zeigt Haben am Pfeil, warum du den gesamten Rest nicht übernehmen kannst.

Weist Haben auf einen älteren Entwurf mit übernommenen Abschlägen hin, bleiben diese beim Speichern erhalten. Für eine Teilkorrektur legst du am besten von der Schlussrechnung aus eine neue Korrektur an.

### Storno und Korrektur gemeinsam

- Sie bekommen eine eigene Nummer aus demselben Nummernkreis und das heutige Datum.
- Sie gehen an Anschrift und Ansprechpartner der ursprünglichen Rechnung, auch wenn sich der Kontakt seither geändert hat, und übernehmen Umsatzsteuer-Behandlung, USt-IdNr. des Kunden, Hinweis, Preismodus, Kurs, Sprache und [Referenznummern](rechnungen-angaben.md#referenznummern).
- Sie bleiben beim Kunden der ursprünglichen Rechnung: Mit einem anderen Kunden speichert und schreibt Haben den Entwurf nicht fest. Ging die Rechnung an den falschen Kunden, storniere sie und stelle dem richtigen eine neue aus.
- PDF und E-Rechnung verweisen auf die ursprüngliche Rechnung („zur Rechnung 2026-034 vom …“); in der E-Rechnung sind sie eine Gutschrift.
- Eine stornierte Rechnung lässt sich nicht noch einmal stornieren oder korrigieren, Storno und Korrektur selbst nicht weiter korrigieren.
- Ausgebuchte oder verrechnete Rechnungen stornierst du erst, wenn du [Ausbuchung](rechnungen-ausbuchen.md) bzw. [Verrechnung](rechnungen-verrechnen.md) aufgehoben hast.
- Die Korrektur übernimmt die [Anhänge](rechnungen-versenden.md#zusätzliche-anhänge) der Rechnung; Storno, Kopie und Ersatzrechnung übernehmen keine.

Auf dem Storno steht „Die ursprüngliche Rechnung wird storniert.“, ohne Kundensaldo und ohne Zusage einer Auszahlung.

Die ursprüngliche Rechnung zeigt unter **Korrekturen** alle Stornos und Korrekturen, eine stornierte Rechnung zusätzlich einen roten Hinweis.

Im Bankabgleich ist eine stornierte Rechnung nicht mehr offen. Eine Korrektur, oder ein Storno einer schon bezahlten Rechnung, steht dort als offener Posten mit negativem Betrag, dem du die Rückzahlung an den Kunden zuordnest.

### Umsatzsteuer der Korrektur

Haben rechnet die Umsatzsteuer der Korrektur aus dem Gesamtstand je Steuersatz, nicht aus dem Netto der Korrektur allein, damit nach jeder Korrektur genau die Steuer auf dem geminderten Entgelt steht ([§ 17 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html), [Abschn. 14.5 Abs. 20 UStAE](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile&v=57)).

Die Steuer einer Korrektur kann deshalb um einen Cent von ihrem Netto × Satz abweichen, beim Festschreiben auch vom Entwurf:

| | Netto | USt 19 % | Stand danach (Netto / USt) |
| --- | --- | --- | --- |
| Rechnung | 100,00 | 19,00 | 100,00 / 19,00 |
| Korrektur A | −0,50 | −0,09 | 99,50 / 18,91 |
| Korrektur B | −99,50 | −18,91 | 0,00 / 0,00 |

Ein Storno nimmt jeden Beleg genau mit den Beträgen zurück, die auf ihm stehen.

### Rechnung für dieselbe Leistung austauschen

Ändert sich nur der Beleg, nicht die Leistung oder das Entgelt, stornierst du die Rechnung und wählst auf ihrer Seite **Ersatzrechnung erstellen**.

Gleich bleiben müssen Kunde, Leistungszeitraum, Währung, Steuerbehandlung, Beträge je Steuersatz und [Kaution](rechnungen-positionen.md#kaution). Bei einer Rechnung zur Auftragsbestätigung oder aus Lieferscheinen gilt das auch für Positionen und Mengen.

Bei zugeordneten Positionen prüft Haben die Erlöse auch je Steuersatz und Kombination aus KOST1, KOST2 und [eigenem Erlöskonto](buchhaltung-eigene-konten.md#eigene-erlöskonten). Eine Entgeltänderung ist eine Rechnungskorrektur.

Ist auf dem Storno schon etwas erstattet oder verrechnet, lehnt Haben den Austausch ab, ebenso wenn die Leistung seit dem Storno über die [Auftragsbestätigung](auftragsbestaetigungen.md#ersatzrechnung-zur-auftragsbestätigung) oder aus einem [Lieferschein](lieferscheine.md#rechnung-aus-lieferscheinen) neu berechnet ist oder ihr Lieferschein nicht mehr gilt.

Ob der Kunde [Privatkunde in einem anderen EU-Land](rechnungen-eu-privatkunden.md#antwort-nachholen) ist, darfst du an der Ersatzrechnung nachholen, außer bei Rechnungen nach § 19 UStG.

Nach einer festgeschriebenen Rechnungskorrektur lehnt Haben den Austausch ab.

Der neue Beleg verweist auf den Vorgänger; die Umsatzsteuer wird einmal erfasst, und bisherige Zahlungen zählen auf den offenen Betrag der Ersatzrechnung.

Das Storno begründet dann keine Erstattung. Den Austausch eines Stornos aus einem abgeschlossenen Jahr klärst du im Abschluss dieses Jahres.

### Bereits bezahlte Rechnung

Storno und Rechnungskorrektur mindern die Umsatzsteuer auf schon vereinnahmtes Entgelt erst mit der Rückzahlung an den Kunden, bei Soll wie bei Ist ([UStAE 17.1 Abs. 2 Satz 3 und Abs. 8 Satz 5](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf), [§ 17 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html)).

Bei steuerfreien Umsätzen und Ausfuhrlieferungen gilt das ebenso für Kz 48 und 43; Anzahlungsrechnungen laufen über den [Anzahlungsweg](rechnungen-abschlaege.md#anzahlung-vor-leistung-vorgabe).

- Zurückgehalten wird nur die Überzahlung, also was mehr bezahlt ist als das geminderte Entgelt. Den unbezahlten Teil mindert die Korrektur bei Soll in ihrem eigenen Monat.
- Ordne die Rückzahlung im Bankabgleich dem Storno oder der Korrektur zu; bei Raten zählt jede im Monat ihrer Zahlung. Eine [Verrechnung](rechnungen-verrechnen.md) ist keine Rückzahlung.
- Bei Soll bucht Haben die Minderung auf die Überzahlung am Tag der Korrektur auf „Umsatzsteuer nicht fällig“ und erst mit der Rückzahlung auf „Umsatzsteuer“.

Beispiel (Soll): Rechnung 1.190 €, bezahlt 1.100 €, im Juni Korrektur über 119 €.

Im Juni mindern sich 75,63 € netto und 14,37 € Steuer; die 29 € Überzahlung bleiben besteuert, bis du sie im Juli zurückzahlst (24,37 € und 4,63 €).
