---
title: "Voranmeldung prüfen, abgeben und berichtigen"
description: >-
  Vorprüfung, veralteter Entwurf, Werte von Hand, Fälligkeit, Übermitteln an ELSTER, Vermerk einer Abgabe und
  berichtigte Anmeldung.
---

# Prüfen und abgeben

## Vorprüfung

Solange die Anmeldung nicht abgegeben ist, prüft Haben, was im Monat noch fehlt und die Zahlen verfälschen könnte.

Jeder Hinweis verlinkt auf die passende Liste, bei offenen Umsätzen, Belegen und Rechnungsentwürfen nur mit den gezählten Einträgen. Die Hinweise blockieren nichts, außer wartenden Belegen beim Senden.

Dieselbe Prüfung gibt es unter **Auswertungen › Vorprüfung** für jeden Monat, auch wenn du im Quartal oder gar keine Voranmeldung abgibst oder sie schon abgegeben ist. Dort steht zusätzlich:

- **Voranmeldung:** ob sie fehlt, überfällig ist oder nach der Abgabe nicht mehr zu den Buchungen passt.
- **Geldtransit:** was am Monatsende darin stand, unter „Zur Kenntnis“. Ein Übertrag, der im Folgemonat ankommt, zählt nicht, sobald das Konto wieder ausgeglichen ist.
- **Konten mit altem Stand:** Umsätze enden mehr als drei Monate vor dem Monat. Kommen keine mehr, [leg das Konto still](bank-konto-entfernen.md#konto-stilllegen).
- **Zur Kenntnis:** Hinweise, bei denen womöglich nichts zu tun ist. Sie halten den Monat nicht offen.
- **Erledigt:** die Bereiche, zu denen Haben nichts gefunden hat.

„April 2026 ist vollständig“ heißt es nur, wenn nichts offen ist und mindestens ein Konto Umsätze bis zum Monatsende hat.

Ob ein Beleg ganz fehlt, kann Haben nicht wissen. Haben rechnet bei jedem Aufruf neu und sperrt den Monat nicht. Auch der [Zugang der Steuerberatung](steuerberatung.md) sieht die Seite.

Ein noch nicht freigegebener Beleg ohne Kurs löst nur eine Warnung aus, wenn sein Belegdatum im Zeitraum liegt oder fehlt: Er ist wie andere ungebuchte Belege noch zu prüfen.

Ein zum Buchen freigegebener, auf den BMF-Kurs wartender Beleg sperrt dagegen die betroffene Meldung, wenn er im Datenstand der Sendevorbereitung wartet. So verhindert Haben, dass die freigegebene Buchung unbemerkt in der Meldung fehlt.

| Hinweis | Gewicht | Prüfung |
| --- | --- | --- |
| Umsätze vom Konto … nur bis TT.MM. | Warnung, bei GmbH und UG Hinweis | Die Umsätze eines Kontos hören vor dem Ende des Zeitraums auf, höchstens drei Monate vor seinem Anfang, gezählt wie in der [BWA](bwa-hinweise.md). |
| … wiederkehrende Rechnungen oder Dauerbelege sind fällig und noch nicht angelegt | Warnung | Haben legt sie sonst am Termin selbst an; den Grund nennt die Vorlage. |
| … Ausgaben im Zeitraum ohne Beleg oder Zuordnung | Warnung | Bankausgänge im Monat, die nicht voll zugeordnet sind. Ohne Beleg wird keine Vorsteuer angesetzt. |
| … Zahlungseingänge im Zeitraum noch nicht zugeordnet | Warnung bei Ist, Hinweis bei Soll | Bankeingänge im Monat ohne volle Zuordnung. Bei Ist fehlt sonst Umsatzsteuer. |
| … Belege sind noch nicht gebucht | Warnung | Ungebuchte Belege mit Belegdatum im Monat oder ganz ohne Belegdatum; Vorlagegrundlagen (abgelegt oder in Vorlage) zählen nicht. |
| … Belege warten auf den Umrechnungskurs | Warnung, sperrt **Senden** | Wartende Belege, die Haben im Zeitraum buchen würde, fehlen in den Zahlen; was du tun kannst, steht unter [Fremdwährung](belege-fremdwaehrung.md). |
| … Rechnungsentwürfe mit Datum im Zeitraum | Hinweis | Nicht festgeschriebene Rechnungen mit Rechnungsdatum im Monat. |
| Umsätze zu 0 % ohne Kennzahl | Warnung | Haben meldet sie nicht; welche das sind und was du tust, steht unter [Umsatzsteuer (Kz 81, 86 und 87)](umsatzsteuer-kennzahlen.md#umsatzsteuer-kz-81-86-und-87). |
| Im Journal passt etwas nicht | Warnung | Eine Buchung, deren Steuer nicht zur Bemessungsgrundlage passt, oder die gesendete ZM des Quartals passt nicht zu Kz 21 bzw. 41 ([Abgleich im Journal](buchhaltung-abgleich.md)). |
| Umbuchungen vom Zwischenkonto fehlen | Warnung | Eine fällige Umbuchung geparkter Vorsteuer ließ sich nicht buchen oder steht noch aus (im [Zugang der Steuerberatung](steuerberatung.md) und in den [KI-Werkzeugen](ki-assistenten.md) bucht Haben nichts); ihre Steuer fehlt, bis der Inhaber die Voranmeldung öffnet. |
| Die Buchung vom TT.MM.JJJJ steht in keiner Voranmeldung | Warnung | Eine nicht stornierte Buchung vor 2000 oder nach 2100, meist mit vertipptem Jahr, siehe [Buchung mit vertipptem Jahr](#buchung-mit-vertipptem-jahr). |
| Bitte prüfen: Vorsteuer … | Hinweis | Die Vorsteuer eines Belegs weicht von Netto mal Satz ab, meist weil der Lieferant je Position rundet. |

Verrechnete und als [privat gekennzeichnete](bank-privatkonto.md#privates-konto-umsätze-ohne-buchungsart) Bankumsätze zählen nicht.

### Buchung mit vertipptem Jahr

Haben bucht nur zwischen dem 01.01.2000 und dem 31.12.2100. Ältere Versionen nahmen auch ein vertipptes Datum wie den 12.11.1026 an; die Steuer einer solchen Buchung steht in keiner Voranmeldung. So holst du sie nach:

1. **Zu den Buchungen** im Hinweis öffnet den Monat der Buchung; von dort geht es zu Beleg oder Rechnung.
2. Den [Beleg](belege-stornieren.md), die [Rechnung](rechnungen-korrigieren.md) oder die freie Buchung stornieren. Die Gegenbuchung steht am selben vertippten Tag und ändert deshalb keine Voranmeldung.

    War die Rechnung schon bezahlt, behält Umsatzsteuer, die mit der Zahlung in einer Voranmeldung stand (Ist-Versteuerung, Anzahlung), ihren Monat; sie mindert sich erst mit der [Rückzahlung](rechnungen-korrigieren.md#bereits-bezahlte-rechnung).
3. Mit richtigem Datum neu erfassen, eine Rechnung über **Kopieren**, nicht als Ersatzrechnung: Die buchte die Umsatzsteuer nicht nach. Ist die Voranmeldung für diesen Monat schon abgegeben, ist eine [berichtigte Anmeldung](#berichtigte-anmeldung) nötig.

Eine Schlussrechnung, die eine Anzahlung abzieht, lässt sich so nur bei der EÜR mit Ist-Versteuerung berichtigen. Bei Bilanzierung nimmt Haben die neue nur mit demselben Leistungsdatum an wie die stornierte. Bei der EÜR mit Soll-Versteuerung bleibt die Umsatzsteuer der Anzahlung im vertippten Jahr. Kläre den Fall mit deiner Steuerberatung.

Hast du inzwischen den [Kontenrahmen gewechselt](buchhaltung-kontenrahmen.md#wechsel-des-kontenrahmens), nimmt das vertippte Jahr keine Buchung mehr an. Storno und Korrektur der Rechnung gehen dann nur noch bei der EÜR mit Ist-Versteuerung oder als Kleinunternehmer, mit dem Datum des Stornos: Dort zählt erst die Zahlung. Sonst lehnt Haben sie ab, denn die Gegenbuchung minderte Umsatzsteuer oder Erlöse, die in diesem Jahr nie enthalten waren; mit Leistungsdatum gilt das bei Soll-Versteuerung auch für Skonto und Ausbuchung. Kläre den Fall mit deiner Steuerberatung.

## Veralteter Entwurf

Ein gespeicherter berechneter Entwurf friert die Zahlen nicht ein. Ändern sich danach Buchungen im Monat, zeigt die Seite: „Die Buchungen haben sich seit dem Speichern geändert; angezeigt sind die aktuellen Werte.

Beim Senden werden sie übernommen.“ Manuelle Entwürfe bleiben, wie sie sind.

## Fälligkeit

Die Voranmeldung ist am 10. nach Ablauf des Zeitraums fällig (§ 18 Abs. 1 UStG), mit [Dauerfristverlängerung](umsatzsteuer-dauerfrist.md#dauerfristverlängerung) einen Monat später; wie Wochenenden und Feiertage zählen, steht unter [Fristen](fristen.md#welche-fristen). Das Datum steht unter den Kennzahlen.

## Übermitteln an ELSTER

Rechts steht der Bereich **An ELSTER übermitteln** mit Zertifikat, **Zertifikats-PIN** und dem Haken **Nur Testübermittlung**. Wie du prüfst, testweise und echt sendest und was ohne ERiC (simuliert), ohne Hersteller-ID oder ohne Zertifikat geht, steht unter [Abgabe an ELSTER](elster-direkt.md#direkt-aus-haben).

Ist eine echte Übermittlung ohne Antwort geblieben, [klärst du zuerst](elster-fehler.md#unklare-übermittlung-klären), ob die Voranmeldung angekommen ist; ebenso bei Dauerfristverlängerung und Zusammenfassender Meldung.

Ohne Hersteller-ID gibst du in Mein ELSTER ab, am einfachsten über den [XML-Import](elster-mein-elster.md#xml-import-in-mein-elster) mit **XML für Mein ELSTER**, sonst mit **Werte für Mein ELSTER kopieren** und der [Erweiterung](elster-mit-erweiterung.md#umsatzsteuer-voranmeldung).

### Abgabe außerhalb von Haben vermerken

Hast du die Voranmeldung außerhalb von Haben abgegeben, vermerkst du das unter **Schon anders abgegeben?** mit Tag, Transferticket, Kz 83 laut Protokoll und dem Übermittlungsprotokoll ([Abgabe vermerken](elster-vermerken.md#abgabe-außerhalb-von-haben-vermerken)).

Haben vergleicht nur Kz 83 laut Protokoll mit der Anmeldung, weil sie über Zahllast und Zahlung entscheidet; welche Abweichung es annimmt, steht dort.

### Verlauf und Protokoll

Der Bereich **Verlauf** listet für den Zeitraum jede Prüfung, Testübermittlung und Übermittlung, rechts „OK“ oder „Fehler“ mit dem Zeitpunkt. Darunter stehen Transfer-Ticket und bei einem Fehler die Meldung mit dem Code.

Dazu kommt jeder Abgabevermerk als „Abgegeben“ mit dem Tag der Abgabe, gegebenenfalls mit „außerhalb von Haben bezahlt“. **Protokoll** öffnet das PDF. Darunter stehen die zuletzt abgegebenen Voranmeldungen aller Zeiträume mit ihrer Zahllast. Im [Jahresexport](exporte-jahresarchiv.md#jahresexport) liegen die Protokolle unter `umsatzsteuer/<JJJJ-MM>/`.

## Berichtigte Anmeldung

Eine abgegebene Anmeldung ist gesperrt. Stellst du danach einen Fehler fest, legst du mit **Berichtigte Anmeldung anlegen** einen neuen Entwurf an. Er übernimmt die Werte der zuletzt abgegebenen Anmeldung und trägt Kz 10 = 1.

War die ursprüngliche Anmeldung aus den Buchungen berechnet, rechnet Haben die berichtigte vor dem Senden neu; korrigierst du also erst die Buchungen, landen die richtigen Werte darin. Senden oder vermerken geht wie bei der ersten Anmeldung.

In einem Jahr, dessen Abweichungen beim [Update auf das Journal](installation-updates.md#update-auf-das-journal) übernommen wurden, beginnt die Berichtigung mit den gesendeten Werten in den Eingabefeldern, und Haben zeigt je Kennzahl den gesendeten Wert, den aus dem Journal und die Differenz.

Eine beim Vermerk angenommene Rundung steht dort als Differenz bei Kz 83; die Berichtigung übernimmt sie nicht, sie rechnet Kz 83 aus ihren Werten. Stammt die Differenz aus der Übernahme, bleibt der gesendete Wert; war der gesendete Wert falsch, gehört die Korrektur in die Berichtigung ([§ 153 Abs. 1 Satz 1 Nr. 1 AO](https://www.gesetze-im-internet.de/ao_1977/__153.html)).

### Buchen in einen abgegebenen Zeitraum

Festgeschrieben wird die Anmeldung, nicht der Monat: Buchungen im Monat sind danach weiter möglich. Ändert eine Buchung die Kennzahlen einer abgegebenen oder vermerkten Voranmeldung, fragt Haben vorher nach und nennt Zeitraum und Wirkung. Das gilt, wenn du einen Beleg buchst, im Bankabgleich zuordnest oder Vorschläge bestätigst, eine Zahlung von Hand einträgst, Rechnungen festschreibst oder eine [falsch übernommene Rechnung zurücknimmst](rechnungen-fremdsystem.md#falsch-übernommen). Mehrere Buchungen auf einmal ergeben eine Frage.

| Mit der Buchung | Was daraus folgt |
| --- | --- |
| steigt die Umsatzsteuer oder sinkt die Vorsteuer | Fehlte das in der Voranmeldung, war zu wenig gemeldet: Berichtige sie dann unverzüglich ([§ 153 Abs. 1 AO](https://www.gesetze-im-internet.de/ao_1977/__153.html)). |
| steigt die Vorsteuer | Kam die Rechnung erst nach dem Zeitraum an, war die Voranmeldung richtig: Die Vorsteuer gehört in den Zeitraum, in dem du die Rechnung bekommen hast ([§ 15 Abs. 1 Satz 1 Nr. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html), UStAE 15.2 Abs. 2). Lag sie schon vor, kannst du berichtigen oder die Vorsteuer in der Jahreserklärung abziehen. |
| sinkt die Umsatzsteuer | Fehlte das in der Voranmeldung, war zu viel gemeldet: Du kannst sie berichtigen oder es in der Jahreserklärung ausgleichen. |
| bleibt die Steuer gleich | Andere Kennzahlen ändern sich, etwa bei § 13b mit vollem Vorsteuerabzug: Prüfe, ob du berichtigen musst. |

Ob eine außerhalb von Haben abgegebene Voranmeldung den Betrag schon enthielt, weiß Haben nicht. Vorsteuer zählt Haben nach dem Belegdatum. In den Zeitraum des Eingangs kommt sie nur mit [Werten von Hand](#werte-von-hand-ändern).

Ohne Rückfrage buchen Kasse, übernommene Rechnungen, Storno, **Rest ausbuchen** an Rechnung oder Beleg, das Aufheben einer Zuordnung, bei Ist-Versteuerung und als Kleinunternehmer die Rückzahlung einer stornierten Rechnung ohne Umsatzsteuer, wiederkehrende Rechnungen mit **Sofort festschreiben**, Belege, die auf den [Kurs des BMF](belege-fremdwaehrung.md#wenn-der-kurs-noch-fehlt) gewartet haben, REST-API und KI-Assistenten. Die Automatik im Bankabgleich bucht nicht in einen abgegebenen Zeitraum, sie lässt den Umsatz als Vorschlag stehen. Weichen die Kennzahlen danach von den abgegebenen ab, zeigt die Seite des Zeitraums einen Hinweis mit den neuen Werten.

## Werte von Hand ändern

Auf der Seite **Umsatzsteuer** steht unter den Kennzahlen der Link **Werte von Hand ändern (nur in Ausnahmen)**. Damit gibst du die Kennzahlen selbst ein; dann ist eine **Begründung der Abweichung** Pflicht (mindestens 10 Zeichen).

Darunter stehen die berechneten Werte zum Vergleich. Gespeichert werden die eingegebenen Werte, die Begründung und die berechneten Werte zum Zeitpunkt des Speicherns. Nach dem Senden zeigt die Seite „Manuell überschrieben: …“ mit der Begründung.

Manuelle Werte außer Kz 50 dürfen negativ sein, etwa wenn im Monat Gutschriften überwiegen. **Zurück zu den berechneten Werten** verwirft die Eingabe.

### Berichtigung nach § 15a (Kz 64)

Die Berichtigung des Vorsteuerabzugs nach [§ 15a UStG](https://www.gesetze-im-internet.de/ustg_1980/__15a.html) rechnet Haben nicht. Hat die Steuerberatung sie gerechnet, trägst du sie unter **Werte von Hand ändern** in Kz 64 ein: nachträglich abziehbare Vorsteuer ohne Vorzeichen, zurückzuzahlende mit Minus ([Anleitung zur Umsatzsteuer-Voranmeldung 2026, Zeile 44](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf?__blob=publicationFile&v=7#page=14)).

Damit gilt die ganze Anmeldung als von Hand geändert ([Veralteter Entwurf](#veralteter-entwurf)); trag Kz 64 erst ein, wenn der Zeitraum gebucht ist. Mit Wert steht Kz 64 auch nach dem Senden in der Kennzahlen-Tabelle, und eine [berichtigte Anmeldung](#berichtigte-anmeldung) übernimmt sie.

In welche Meldung die Berichtigung gehört ([§ 44 Abs. 3 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__44.html), UStAE 15a.11 Abs. 4 und 6):

- **Mehr als 6.000 €** für ein Wirtschaftsgut im Jahr: in die Voranmeldung des Zeitraums, in dem sich die Verhältnisse geändert haben.
- **Verkauf oder Lieferung nach § 3 Abs. 1b UStG** (Entnahme, unentgeltliche Zuwendung): für dieses und die restlichen Jahre in die Voranmeldung des Zeitraums der Lieferung, auch unter 6.000 €.
- **Sonst** nur in die Umsatzsteuererklärung.

In der Umsatzsteuererklärung trägst du alle Berichtigungen des Jahres ein, auch die schon in Kz 64 gemeldeten ([Berichtigung nach § 15a](jahreserklaerung-umsatzsteuer.md#berichtigung-nach--15a)).
