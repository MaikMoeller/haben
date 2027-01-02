---
title: "Rechnungen aus anderen Programmen übernehmen"
description: >-
  Ausgangsrechnungen aus Kundenportal oder Praxissoftware laufend nach Haben übernehmen: hochladen, Angaben prüfen, buchen, viele auf einmal.
---

# Rechnungen aus einem Fremdsystem

Schreibt ein anderes Programm deine Rechnungen, etwa ein Kundenportal oder eine Praxissoftware, übernimmst du sie laufend nach Haben.

> [!WARNING]
> Übernimm eine Rechnung nur, wenn sie in keinem anderen Programm mehr verbucht wird: Der Erlös steht dann in Haben.

Mehr dazu: [Sammelkontakt und erhaltene Gutschrift](rechnungen-fremdsystem-kunden.md), [Storno und Korrektur](rechnungen-fremdsystem-storno.md).

## Eine Rechnung übernehmen

1. Auf der Seite **Rechnungen** **Ausgangsrechnung hochladen** wählen (nur der Inhaber) und das PDF oder die [E-Rechnung als XML](#e-rechnung-ohne-pdf) wählen. Oder die Datei kommt von selbst unter **Zu übernehmen** an: per E-Mail aus dem [Ordner für Ausgangsrechnungen](belege-email.md) oder über die [REST-API](api-weitere-rechnungen.md#ausgangsrechnungen-aus-einem-fremdsystem).
2. [Angaben prüfen](#angaben-prüfen).
3. Sind Kostenstellen angelegt, [KOST1 und KOST2 wählen](#kostenstellen).
4. Optional unter **Bankabgleich** Bestellnummer, Auftragsnummer und Verwendungszweck: Mit ihnen findet der [Bankabgleich](bank-vorschlaege.md) die Zahlung. Die übrigen [Referenznummern](rechnungen-angaben.md#referenznummern) übernimmt Haben aus der E-Rechnung.
5. **Übernehmen** und die Rückfrage mit Nummer, Kunde, gewählten Kostenstellen und Betrag bestätigen. Sind Kostenstellen angelegt und keine gewählt, steht dort „ohne Kostenstelle“.

Die Rechnung steht festgeschrieben in der Liste, mit Nummer und Original aus dem Fremdsystem, und ist gebucht wie eine eigene ([Buchungen](rechnungen-buchungen.md#buchungen)).

**XML herunterladen** gibt das XML der E-Rechnung in UTF-8 aus, auch wenn das Original anders kodiert ist; die Angabe im Kopf passt dazu. Das PDF bleibt unverändert.

### Angaben prüfen

Trägt die Datei eine E-Rechnung, schlägt Haben Nummer, Datum, Fälligkeit, Leistungszeitraum, Steuer je Satz und den Kunden vor; sonst trägst du die Angaben ein.

- **Kunde und Steuer:** Kunde und Steuerbehandlung prüfen, bei steuerfreien Umsätzen die Befreiungsvorschrift, bei Leistungen ins Ausland das Land des tatsächlichen Leistungsorts.
- **Anlage verkauft:** **Verkauf aus dem Anlagevermögen** auf **Ja** stellen ([Verkauf aus dem Anlagevermögen](rechnungen-steuerhinweise.md#verkauf-aus-dem-anlagevermögen)).
- **Vorauszahlung:** Bei einer [Vorauszahlung](rechnungen-abschlaege.md#vorauszahlung-auf-normale-rechnungen) den Leistungstag oder Leistungszeitraum eintragen, auch wenn die Zahlung im selben Monat eingeht.
- **Soll:** Leistungstag oder Leistungszeitraum auch dann eintragen, wenn Leistung und Rechnung in verschiedene Monate fallen.

### E-Rechnung ohne PDF

Schreibt dein Programm nur XML (XRechnung oder eine andere E-Rechnung nach EN 16931, CII oder UBL), übernimmst du die Datei selbst, auch ein Storno, eine Korrektur oder eine Gutschrift. Gebucht wird wie mit PDF. Haben bewahrt die XML-Datei unverändert auf und zeigt die [Angaben aus ihr](belege-e-rechnung.md#e-rechnung-ansehen); heruntergeladen, verschickt und archiviert wird die Datei selbst.

In der Rechnungsliste lädst du sie direkt an der Zeile, unter **Zu übernehmen** siehst du sie dir mit **Ansehen** im Menü an, auf der Seite **Bank** öffnet **E-Rechnung ansehen** die Angaben. Stornierst, korrigierst oder kopierst du sie in Haben, gilt das Format des Kunden wie bei einem neuen Entwurf.

Die Profile MINIMUM und BASIC-WL sind keine E-Rechnung und brauchen das PDF. Die Suche findet sie wie andere Rechnungen, nur nicht über Text aus der Datei.

### Kostenstellen

Sind [Kostenstellen](buchhaltung-kostenstellen.md) angelegt, wählst du unter **Kostenstellen** KOST1 und KOST2. Sie gelten für die ganze Rechnung, auch bei mehreren Steuersätzen, und lassen sich nach dem Übernehmen nicht ändern.

Mit [Sphären](buchhaltung-sphaeren.md) ist eine KOST1 mit Sphäre Pflicht; ist keine gewählt, steht das beim **Übernehmen** am Feld. Ist eine Kostenstelle aus den Angaben der REST-API inzwischen archiviert, bleibt das Feld leer, und ein Hinweis nennt sie.

### Nummer

Trägt die Rechnung eine Nummer in deinem [Nummernformat](einrichtung-nummern.md#rechnungsnummern) über deinem Zähler, bekommt deine nächste eigene Rechnung eine höhere Nummer; sonst bleibt dein Nummernkreis unberührt.

Die Nummer bleibt, wie sie auf der Rechnung steht, auch mit `/` oder `\` (`RE-2026/0042`). In Dateinamen von Download, E-Mail-Anhang und Jahresarchiv wird daraus `-` (`RE-2026-0042`).

Nur unsichtbare Zeichen nimmt Haben heraus und weist darauf hin: `2026-007` mit einem Leerzeichen ohne Breite dahinter ist dieselbe Nummer wie `2026-007`.

### Zeichen, die Haben nicht drucken kann

Steht ein [Zeichen, das Haben nicht drucken kann](rechnungen-festschreiben.md#zeichen-die-haben-nicht-drucken-kann), etwa ein chinesisches, in Rechnungsnummer, Bestellnummer, Auftragsnummer oder Kundenname, nennt Haben beides und übernimmt die Rechnung erst, wenn du es geändert hast. Mit [eigenen Schriften](belegvorlagen-hochladen.md#eigene-schriften) kannst du trotzdem übernehmen, denn eine davon kann das Zeichen enthalten.

Ein Storno oder eine Korrektur aus dem Fremdsystem übernimmt Haben auch mit solchen Zeichen, sonst ließe sich die Rechnung nicht aufheben.

Eine früher so übernommene Rechnung lässt sich in Haben stornieren: Im PDF des Stornos steht `□` für jedes Zeichen, das der Schrift IBM Plex Sans fehlt, die E-Rechnung darin nennt den genauen Text. Bei einer Korrektur gilt das für Nummer und Kunde der Rechnung; Positionen und Bestellnummer änderst du im Entwurf.

[Mahnung](rechnungen-mahnen.md), [Übersicht offener Rechnungen](rechnungen-raten.md#offene-rechnungen-senden), [Vereinbarung über Ratenzahlung](rechnungen-raten.md#ratenzahlung) und [Lieferschein](lieferscheine.md#aus-einer-rechnung) nennen eine solche Rechnung ebenfalls mit `□`, auch eine aus dem [Umzug](#übernommene-rechnungen-aus-dem-umzug); der GiroCode der Mahnung enthält die genaue Nummer.

Steht das Zeichen in Name oder Anschrift des Kontakts, in Einleitung oder Schluss der Mahnung oder in einer Position des Lieferscheins, entsteht der Beleg nicht, und Haben nennt Zeichen und Stelle. Ändere es dort.

## Mehrere auf einmal

Unter **Ausgangsrechnung hochladen** wählst du bis zu 50 Dateien (PDF oder XML) oder ziehst sie auf die Dateiauswahl.

Ab zwei Dateien füllst du nichts aus: Sie warten unter **Zu übernehmen**, gebucht ist noch nichts. Eine Liste nennt je Datei die Nummer (nur aus einer E-Rechnung) und was auffällt:

- **Abgelehnt:** weder PDF noch E-Rechnung, leer oder größer als 20 MB; die übrigen kommen trotzdem an.
- **Dieselbe Datei:** Sie wartet schon, ist übernommen oder ist das Original einer Rechnung in Haben.
- **Nummer gibt es schon** oder **Nummer doppelt:** Die Datei wartet, prüf sie vor dem Übernehmen.

Eine früher verworfene Datei wartet wieder. Die Liste siehst du nur direkt nach dem Hochladen.

## Alle eindeutigen übernehmen

[Ungewöhnliche Rechnungsdaten](belege-pruefen.md#datum-prüfen) schreibt Haben in der Rückfrage bei der jeweiligen Rechnung aus. Prüfe diese Tage vor dem Übernehmen.

**Alle eindeutigen übernehmen** unter **Zu übernehmen** übernimmt nach einer Rückfrage alle Rechnungen, bei denen das Formular nichts zu entscheiden hätte, gebucht wie mit **Übernehmen**.

Die Rückfrage nennt Nummer, Kunde, Steuerbehandlung, Kostenstellen (ohne Kennung aus den Angaben „ohne Kostenstelle“, sobald welche angelegt sind) und Betrag.

### Wann eine Rechnung eindeutig ist

- Die Datei ist oder enthält eine E-Rechnung, die kein Storno und keine Rechnungskorrektur ist und zu der Haben keinen Hinweis zeigt.
- Der Kunde steht fest, als nicht archivierter Kontakt, der zum Käufer auf der E-Rechnung passt, oder als [Sammelkontakt](rechnungen-fremdsystem-kunden.md#sammelkontakt-für-privatkunden), den die Angaben der REST-API nennen.
- Die E-Rechnung oder die Angaben der REST-API nennen ein Fälligkeitsdatum und ein Leistungsdatum oder einen Leistungszeitraum.
- Bei eingeschalteten [Sphären](buchhaltung-sphaeren.md) nennen die Angaben der REST-API eine KOST1 mit Sphäre.
- Die Nummer gibt es in Haben noch nicht; tragen mehrere Rechnungen dieselbe Nummer, übernimmt Haben nur die erste, die sonst eindeutig ist.
- Die Steuer lässt nur eine Behandlung zu: regulär zu 19 % oder 7 % (Steuerkategorie S), als Kleinunternehmer § 19 UStG (Kategorie E).
- Bei einem Kunden in einem anderen EU-Land, außer mit § 19 UStG, sagen die Angaben der REST-API, ob er [Privatkunde](rechnungen-eu-privatkunden.md) ist und was er bekommt.

### Was übrig bleibt

Die übrigen bleiben mit ihrem Grund stehen, auch eine Rechnung mit Rückfrage zur Umsatzgrenze; nach der Übernahme öffnen sie nacheinander im Formular. Eine Gutschrift ist nie eindeutig: Haben prüft ihre Steuer einzeln, übernimm sie im Formular.

Ist keine eindeutig, nennt Haben nur die Gründe; übernimm sie dann mit **Alle übernehmen**. Ist etwas ausgewählt, gilt der Knopf nur für die Auswahl.

## Beim Übernehmen

### Die Datei daneben

Sobald die Datei gewählt ist, steht sie neben dem Formular in derselben Seitenansicht [wie ein Beleg](belege-pruefen.md#vorschau-und-ansicht), nur ohne Wort übernehmen und Fundstellen, auch bei Storno, Korrektur und **Zu übernehmen**; gespeichert oder gebucht ist dabei noch nichts.

Eine reine XML-Datei zeigt nur ihre Angaben. Trägt ein PDF eine E-Rechnung, stehen zuerst die [Angaben aus ihrem XML](belege-e-rechnung.md#e-rechnung-ansehen) da, umschaltbar auf das **PDF**; Anhänge aus dem XML lädst du erst nach dem Übernehmen herunter. Dieselbe Darstellung zeigen danach die Seite der Rechnung, ihr Fenster in der Liste und die Vorschau auf der Bankseite.

Am Handy öffnet **Beleg** unten sie, bei wenig Platz oder ausgeblendet **Vorschau** neben der Überschrift. Sind **Ausgangsrechnung hochladen** und **Zu übernehmen** zugleich offen, steht nur die daneben, die zuerst da war.

### So wird gebucht

In den Formularen für Rechnung, [Storno und Korrektur](rechnungen-fremdsystem-storno.md#storno-und-korrektur-aus-dem-fremdsystem) klappst du vor dem Übernehmen **So wird gebucht** auf und siehst je Buchung Tag, Konto, Bezeichnung, Soll und Haben.

Die Zeilen folgen deinen Eingaben, ohne zu speichern. Gehört eine Umbuchung der Umsatzsteuer oder eine Erlösabgrenzung dazu, steht sie als eigene Buchung darunter. Lässt sich so nicht übernehmen, steht dort der Grund.

Die Rückfrage zur Umsatzgrenze kommt erst beim **Übernehmen**. Zu einer [Rechnung vor dem Start](rechnungen-fremdsystem-storno.md#storno-oder-korrektur-zu-einer-rechnung-vor-dem-start) erscheint der Abschnitt nach der Antwort zur Zahlung; bei **Nein, noch offen** sagt er, dass Haben nichts bucht. **Alle eindeutigen übernehmen** zeigt ihn nicht.

### Dieselbe Datei als Beleg

Liegt dieselbe Datei noch als offener Beleg unter **Belege**, ist er danach **Abgelegt** („als Ausgangsrechnung“ oder „als Gutschrift“) und nicht mehr als Ausgabe buchbar; am Beleg steht **Zur Rechnung** oder **Zur Gutschrift**.

> [!WARNING]
> Ein schon gebuchter oder auf den Umrechnungskurs wartender Beleg bleibt, wie er ist; gebucht zählt dieselbe Datei als Ausgabe und als Erlös, bis du den Beleg [stornierst](belege-stornieren.md).

Kommt die Datei erst nach der Übernahme als Beleg herein, bleibt er offen: Leg ihn unter **⋯ › Ablegen — kein Buchungsbeleg** ab oder lösche ihn.

Die [Schnellsuche](suche.md#was-sie-findet) und die Rechnungsliste finden auch Text im Original-PDF. Für bereits übernommene Rechnungen liest Haben den Text nach dem Update schrittweise im Hintergrund aus.

## Rundungsbetrag

Shops, die in Bruttopreisen rechnen, nennen in der E-Rechnung oft einen Rundungsbetrag (BT-114): zu zahlen ist der Gesamtbetrag samt Rundung (EN 16931, BR-CO-16), etwa 43,78 € statt 43,77 €. Netto und Steuer trägst du wie gedruckt ein; den Rundungsbetrag liest Haben aus der Datei, zählt ihn zum Netto, bei mehreren Sätzen zu dem mit dem größten Betrag, und bucht ihn auf dessen Erlöskonto. Die Steuer bleibt wie auf der Rechnung, die Bemessungsgrundlage in der Voranmeldung enthält den Cent ([§ 10 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__10.html)). Das gilt auch für Storno und Korrektur.

Die Buchung des Cents auf dem Erlöskonto und in der Bemessungsgrundlage bitte mit Steuerberatung abstimmen.

- Ab 1,00 € übernimmt Haben die Datei nicht.
- Ohne E-Rechnung gibt es keinen Rundungsbetrag.
- Früher übernommene Rechnungen bleiben ohne ihn; bei ihnen bleibt nach der Zahlung der Cent als Überzahlung oder als offener Rest stehen. [Zurücknehmen und neu übernehmen](#falsch-übernommen) holt ihn nach.

## Falsch übernommen

Hast du beim Übernehmen etwas falsch eingetragen, etwa den falschen Kunden, nimmst du die Übernahme zurück und übernimmst dieselbe Datei neu. Der Kunde bekommt davon nichts mit: Seine Rechnung bleibt, wie sie ist.

> [!WARNING]
> Ist die Rechnung selbst falsch oder das Geschäft nicht zustande gekommen, brauchst du ein [Storno oder eine Korrektur](rechnungen-korrigieren.md#storno-und-rechnungskorrektur).

1. Auf der Seite der Rechnung unter **Korrigieren** **Übernahme zurücknehmen** wählen (nur der Inhaber) und mit **Zurücknehmen** bestätigen, auf Wunsch mit Grund.
2. Die Datei auf der Seite **Rechnungen** neu übernehmen: Kam sie über **Zu übernehmen**, wartet sie dort wieder, sonst lädst du sie noch einmal hoch.

Haben hebt die Buchungen der Rechnung am Tag der ursprünglichen Buchung auf, ohne Stornorechnung. Ihre Nummer ist danach für eine neue Übernahme aus dem Fremdsystem frei, nicht für eine eigene Rechnung und nicht für den [Umzug](#übernommene-rechnungen-aus-dem-umzug). Lag sie [über deinem Zähler](#nummer), zählt Haben danach trotzdem von ihr weiter. Die zurückgenommene Rechnung bleibt mit Original und Grund in der Liste, Status **Zurückgenommen**, und zählt in keiner Auswertung mehr. Haben verschickt sie auch nicht mehr per E-Mail.

### Was schon abgegeben oder verschickt ist

Der Dialog nennt, was die Rücknahme berührt; gesperrt ist sie deshalb nicht.

- **Voranmeldung:** War nur der Kunde falsch, stimmt sie nach der neuen Übernahme wieder. Waren Beträge, Datum oder Steuerfall falsch, prüfe sie erst nach der neuen Übernahme, denn dazwischen fehlt die Rechnung ganz. War das Datum falsch, prüfe auch den Zeitraum des richtigen Datums. Hast du zu wenig Steuer gemeldet, gib dann unverzüglich eine [berichtigte Anmeldung](umsatzsteuer-abgeben.md#berichtigte-anmeldung) ab ([§ 153 AO](https://www.gesetze-im-internet.de/ao_1977/__153.html)); war es zu viel, kannst du sie berichtigen. Ändern sich nur andere Kennzahlen, prüfe, [ob du berichtigen musst](umsatzsteuer-abgeben.md#buchen-in-einen-abgegebenen-zeitraum).
- **Zusammenfassende Meldung:** Steht der Kunde darin und waren er, der Betrag oder der Steuerfall falsch, [berichtige sie](umsatzsteuer-zm.md#berichtigung) innerhalb eines Monats, nachdem du den Fehler erkannt hast ([§ 18a Abs. 10 UStG](https://www.gesetze-im-internet.de/ustg_1980/__18a.html)); bis dahin erinnert die zurückgenommene Rechnung daran.
- **Mahnung:** Sag dem Empfänger Bescheid, falls sie an den falschen Kunden ging.

### Wann es nicht geht

- **Erst aufheben:** eine zugeordnete Zahlung, eine Verrechnung, eine Ausbuchung oder eine Ratenzahlung.
- **Nicht mehr möglich:** nach einem Storno, einer Korrektur oder einer Ersatzrechnung, in einer Lastschriftdatei und in einem abgeschlossenen Jahr.
- **Gar nicht:** für ein übernommenes Storno oder eine übernommene Korrektur und für offene Posten aus dem [Umzug](#übernommene-rechnungen-aus-dem-umzug); dort [stornierst oder korrigierst](rechnungen-korrigieren.md) du die Rechnung.

## Steuer und Prüfungen

Es gelten dieselben Prüfungen wie beim Festschreiben, bei Kleinunternehmern auch die Umsatzgrenze. Zur Schwelle für [Privatkunden in anderen EU-Ländern](rechnungen-eu-privatkunden.md) fragt Haben dabei nicht nach; die Übersicht meldet sie danach.

Eine eingebettete E-Rechnung muss zu deinen Angaben passen.

### Nach einem Wechsel

- **Zur [Regelbesteuerung](einrichtung-kleinunternehmer.md#wechsel-zur-regelbesteuerung):** Das Formular bietet § 19 wie der Editor an, wenn die Leistung noch unter § 19 fällt ([Umsatzsteuer der Rechnung](rechnungen-kleinunternehmer.md#nach-dem-wechsel-zur-regelbesteuerung)); bei Steuerkategorie E schlägt Haben ihn dann vor.
- **Zum [Kleinunternehmer](einrichtung-kleinunternehmer.md#wechsel-zum-kleinunternehmer):** Für eine Leistung aus einem Jahr davor bietet es alle Behandlungen außer § 19 an und schlägt die aus der E-Rechnung vor.

## Was nicht geht

| Geht nicht | was du tust |
| --- | --- |
| Fremdwährung, Anzahlungsrechnung (ohne E-Rechnung musst du sie selbst erkennen), Betrag 0 € oder Steuersätze außer 19 %, 7 % und 0 % | von Hand im Editor erfassen |
| Margenbesteuerung (§ 25 UStG), Dreiecksgeschäft, § 13b außer Bauleistung, steuerpflichtige und steuerfreie Positionen auf einer Rechnung | von Hand im Editor erfassen |
| Steuer lässt sich nicht centgenau aus Netto je Satz nachbilden | Beträge wie auf der Rechnung prüfen; sonst von Hand erfassen |
| Nummer gibt es schon, eigene oder fremde, oder sie enthält Steuerzeichen oder [nicht druckbare Zeichen](#zeichen-die-haben-nicht-drucken-kann) | Nummer im Fremdsystem ändern; die Nummer einer [falsch übernommenen](#falsch-übernommen) wird mit der Rücknahme für eine neue Übernahme frei |
| Zahlungsziel über 365 Tage oder Datei über 20 MB | Angaben bzw. Datei anpassen |
| Mit Sphären keine KOST1 mit Sphäre | unter **Kostenstellen** wählen, vorher bei Bedarf anlegen |

Rechtsgrundlagen: Entstehung der Steuer nach [§ 13 UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html), Aufbewahrung der Rechnung in der ausgestellten Form nach [§ 14b UStG](https://www.gesetze-im-internet.de/ustg_1980/__14b.html) und § 147 AO.

## Übernommene Rechnungen aus dem Umzug

Offene Rechnungen, die du beim Umzug als offene Posten übernimmst ([Schritt 3](umzug-offene-posten.md#schritt-3-offene-posten-übernehmen)), erscheinen festgeschrieben mit ihrer bisherigen Nummer und dem Original-PDF; unter **Format** steht die Herkunft.

Gebucht werden sie gegen den Saldenvortrag statt als Erlös, auch Storno und Korrektur, siehe [Wie gebucht wird](umzug-buchung.md#wie-gebucht-wird).
