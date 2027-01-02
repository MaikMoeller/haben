---
title: "Offene Posten zum Stichtag übernehmen"
description: >-
  Schritt 3 beim Umzug: offene Rechnungen und Belege zum Stichtag übernehmen, was dabei entsteht und warum
  manches nicht übernommen wird.
---

# Offene Posten übernehmen

## Schritt 3: Offene Posten übernehmen

Rechnungen, die deine Kunden noch nicht bezahlt haben, und Eingangsrechnungen, die du noch zahlen musst, sollen nach dem Umzug in Haben bezahlt werden.

Dieser Schritt listet sie auf, sobald Belege da sind. Mit **Übernehmen** (oder **Alle … übernehmen**) holst du sie herüber:

- Eine offene **Ausgangsrechnung** wird eine festgeschriebene Rechnung in Haben, mit dem Original-PDF und der Nummer aus dem alten Programm; ohne Nummer bekommt sie `LX-` (Lexware Office), `SD-` (sevDesk) oder `FB-` (FastBill) plus die Kennung von dort. Je Steuersatz entsteht eine Position.
- Ein offener **Ausgabebeleg** wird ein gebuchter Beleg mit Zahlung „Bank“, mit Datei, Lieferant, Nummer, Datum, Fälligkeit und Beträgen je Steuersatz.

    Die Kategorie leitet Haben aus dem alten Programm ab, je Position eine, soweit es sie liefert; sie zählt nur für die Aufteilung in der EÜR.
- Die offene **Zahllast einer Voranmeldung** wird kein Beleg, denn sie ist keine Betriebsausgabe.

    Ihre Lastschrift ordnest du im Bankabgleich als **Umsatzsteuer-Voranmeldung (Zahlung oder Erstattung)** zu (SKR03 1780, SKR04 3820); in der EÜR steht sie in der Zeile „An das Finanzamt gezahlte Umsatzsteuer“.


Fehlt der Ausgangsrechnung ein verknüpfter Kontakt, nutzt Haben einen einzelnen aktiven Kontakt gleichen Namens (ohne Rand-Leerzeichen, unabhängig von Groß- und Kleinschreibung) und ergänzt bei Bedarf die Kundenrolle.

Bei keinem oder mehreren Treffern oder wenn sich die beiderseits angegebene PLZ oder der Ort unterscheiden, legt Haben den Kontakt aus der Rechnungsadresse neu an.

> [!CAUTION]
> **Übernehmen** lässt sich nicht rückgängig machen: Die Rechnung ist danach festgeschrieben, der Beleg gebucht, und der [Stichtag](#stichtag) steht für alle weiteren Posten fest. Eine übernommene Rechnung korrigierst du nur noch mit einer [Stornorechnung](rechnungen-korrigieren.md#storno-und-rechnungskorrektur); einen übernommenen Beleg kannst du gar nicht stornieren, weil er schon im alten Programm gebucht ist, mit Vorsteuerabzug auch angemeldet ([Stornieren](belege-stornieren.md)). Prüfe vorher Stichtag, Kontakt und Beträge. Bei sevDesk und Lexware Office vorher **Erneut abrufen** oder eine neue Sicherung hochladen: Haben trägt dann Zahlungen nach, die dort seit dem letzten Abruf dazugekommen sind ([sevDesk](sevdesk-zahlungen.md#zahlungen), [Lexware Office](lexoffice.md#weiterer-abruf)).

Danach ordnest du die Zahlung wie gewohnt im [Bankabgleich](bank.md) zu. Sie muss in Haben ankommen: Ruft Haben die Bank erst ab einem späteren Tag ab, lädst du den Kontoauszug für die Tage zwischen Stichtag und Abrufbeginn als Datei hoch.

Was dabei gebucht wird und wie Umsatz- und Vorsteuer zählen, steht unter [Wie gebucht wird](umzug-buchung.md). Lies das vor dem Übernehmen.

### Stichtag

Der Stichtag ist der letzte Tag der alten Buchhaltung, beim Wechsel zum Jahresanfang der 31. Dezember.

Offen ist, was an diesem Tag offen war, nicht beim Abruf: Eine Rechnung vom Dezember, die im Januar bezahlt wurde, steht in der Liste, mit dem Betrag, der nach dem Stichtag bezahlt wurde. Eine Zahlung am Stichtag selbst gehört noch zur alten Buchhaltung.

| Fall | Stichtag, den Haben vorschlägt |
| --- | --- |
| Eine Eröffnung ist gebucht (GmbH und UG) | Der Tag vor der Eröffnung, fest |
| Einzelunternehmen, schon ein Posten übernommen | Der Tag vor der Buchung der ersten Übernahme, fest |
| GmbH oder UG mit DATEV-Stapel im Archiv | 31.12. des letzten Stapeljahres, fest; dort setzt die [Eröffnung aus dem Stapel](umzug-gmbh.md#eröffnung-aus-dem-datev-stapel-gmbh-und-ug) an |
| GmbH oder UG sonst | 31.12. des letzten Jahres der alten Buchhaltung, höchstens des Vorjahres |
| Einzelunternehmen | 31.12. des letzten Jahres der alten Buchhaltung; reicht sie ins laufende Jahr, der Tag vor heute |

Das letzte Jahr der alten Buchhaltung ist das Jahr des letzten Belegs bzw. DATEV-Stapels.

Im Einzelunternehmen änderst du den Stichtag vor der ersten Übernahme mit **Stichtag ändern**, etwa beim Wechsel unter dem Jahr auf den Tag vor dem Beginn in Haben. Sobald ein Posten übernommen ist, steht er fest.

### Was nicht übernommen wird

Statt des Knopfs steht der Grund da. Eine Gutschrift an einen Kunden wird Korrektur ihrer Rechnung, wenn diese übernommen ist, sonst eine Korrektur ohne Rechnung in Haben.

| Hinweis | Was du tust |
| --- | --- |
| nach dem Stichtag ausgestellt | Gehört in die Bücher von Haben: dort als Rechnung bzw. Beleg erfassen, oder im Einzelunternehmen den Stichtag später setzen. Eine Gutschrift an einen Kunden zu einer Rechnung davor, die du nicht als offenen Posten übernommen hast, übernimmst du mit [Ausgangsrechnung hochladen](rechnungen-fremdsystem-storno.md#storno-oder-korrektur-zu-einer-rechnung-vor-dem-start); zu einer übernommenen erstellst du in Haben eine [Rechnungskorrektur](rechnungen-korrigieren.md#storno-und-rechnungskorrektur) |
| bis zum Stichtag teilweise bezahlt | Den Rest im alten Programm ausgleichen oder die Zahlung in Haben direkt buchen |
| Stand am Stichtag unklar | Im alten Programm prüfen, wann und was gezahlt wurde, und von Hand erfassen |
| Stand am Stichtag unklar (Original storniert) | Nichts: Ein storniertes Original ist weder Forderung noch Verbindlichkeit |
| Fremdwährung, Steuersatz außer 19, 7 und 0 %, Betrag nicht positiv | Von Hand in Haben erfassen |
| Umsatzsteuer an das Finanzamt | Die Zahlung im Bankabgleich als „Umsatzsteuer-Voranmeldung (Zahlung oder Erstattung)“ zuordnen, eine Sondervorauszahlung als „Sondervorauszahlung bei Dauerfristverlängerung (Zahlung oder Erstattung)“, Umsatzsteuer aus Jahreserklärung oder Bescheid als „[Steuerzahlung](bank-steuern-darlehen.md)“ |
| Gutschrift zu Rechnung …, die noch offen ist | Erst die Rechnung übernehmen; **Alle … übernehmen** macht das in dieser Reihenfolge |
| Einnahmebeleg | Keine Rechnung: den Zahlungseingang direkt buchen. Ist die Umsatzsteuer schon angemeldet (Soll-Versteuerung), darf sie in Haben nicht noch einmal anfallen |
| Abschlagsrechnung | Den Zahlungseingang direkt buchen, mit der Umsatzsteuer wie beim Einnahmebeleg. Übernommen wäre sie eine gewöhnliche Rechnung, die eine [Schlussrechnung](rechnungen-abschlaege.md#schlussrechnung) in Haben nicht abziehen könnte |
| Privatentnahme bzw. -einlage, Stammkapital oder Darlehen, Gesellschafter, Steuern vom Einkommen, Geldtransit | Weder Einnahme noch Ausgabe: die Zahlung im Bankabgleich der genannten Art zuordnen, Stammkapital direkt buchen |
| teils Privates, Gesellschafter, Darlehen, Geldtransit, Umsatzsteuer an das Finanzamt oder Steuern vom Einkommen | Mindestens eine Position ist keine Ausgabe, der Beleg lässt sich nicht als Ganzes übernehmen. Im alten Programm prüfen, nur einen betrieblichen Teil von Hand erfassen und den Rest der Zahlung im Bankabgleich zuordnen |
| Anlagegut (bei EÜR) | Übernommen zählte es mit der Zahlung ganz als Betriebsausgabe. Abziehbar ist aber nur die Abschreibung, bei Grund und Boden oder Beteiligungen sind es die Kosten erst bei Verkauf oder Entnahme ([§ 4 Abs. 3 Sätze 3 und 4 EStG](https://www.gesetze-im-internet.de/estg/__4.html)). Nicht als Beleg erfassen und die Zahlung mit der Steuerberatung klären. Fehlt die Anlage unter **Anlagen** noch und ist sie nicht voll abgeschrieben, dort [übernehmen](anlagen-uebernehmen.md#übernahme-aus-einer-anderen-buchhaltung) |
| Gutschrift zu einem Anlagegut (bei EÜR) | Sie mindert die Anschaffungskosten, nicht die Ausgaben. Mit der Steuerberatung klären |
| Gewerbesteuer, Einkommensteuer (Einzelunternehmen) | Gewerbesteuer ist keine Betriebsausgabe ([§ 4 Abs. 5b EStG](https://www.gesetze-im-internet.de/estg/__4.html)), Einkommen- und Kirchensteuer sind privat ([§ 12 Nr. 3 EStG](https://www.gesetze-im-internet.de/estg/__12.html)): als „Steuerzahlung“ zuordnen |
| Ganz nicht abzugsfähige Bewirtung, Bewirtung unklar oder mehr als 30 % auf dem Konto der nicht abzugsfähigen (sevDesk, bei EÜR) | Eine Position steht auf dem Konto der nicht abzugsfähigen Bewirtung, ohne abzugsfähige daneben oder mit mehr als 30 % der Bewirtung (ohne Trinkgeld). Haben zieht von Bewirtung immer 70 % ab, auch wenn nichts abziehbar ist, etwa ohne Nachweis ([§ 4 Abs. 5 Satz 1 Nr. 2 EStG](https://www.gesetze-im-internet.de/estg/__4.html)). Das Konto in sevDesk prüfen: Ist sie doch abziehbar, von Hand erfassen, sonst die Buchung mit der Steuerberatung klären |
| Kategorien der Positionen passen nicht zu Netto und Steuersatz (bei EÜR) | Der Beleg hat mehrere Kategorien, aber ihre Beträge ergeben nicht die des Belegs, oder Plus und Minus stehen im selben Steuersatz. Im alten Programm prüfen und von Hand erfassen. Ein übernommener Beleg ließe sich nicht mehr ändern |
| Mehrere Kategorien ohne Betrag je Kategorie (Papierkram-ZIP und FastBill, bei EÜR) | Haben kann den Betrag nicht aufteilen. Von Hand erfassen, mit einer Position je Kategorie |
| Datei fehlt, Abruf fehlgeschlagen oder XML der E-Rechnung fehlt | Datei im alten Programm anhängen und **Erneut abrufen**; bei einer Sicherung oder einem Export die neue Datei hochladen. Bringt eine neue Sicherung aus Lexware Office das XML nicht mit, kannst du es [nachreichen](lexoffice.md#xml-von-xrechnungen) |

So erkennt Haben Privates, Darlehen, Steuern vom Einkommen und Anlagegüter:

- **Quelle:** bei sevDesk am Buchungskonto, bei Accountable und JSON-Paketen zuerst an der Kategorie von Haben, sonst am Namen der Kategorie. Einen Namen, der es nicht sagt, erkennt Haben nicht. Prüfe solche Belege vor dem Übernehmen.
- **Anlagegut nach dem Namen:** „Maschinen“ oder „Pkw“ sperren erst über 800 € netto je Position, bis dahin ist der Betrag meist sofort abziehbar ([§ 6 Abs. 2 EStG](https://www.gesetze-im-internet.de/estg/__6.html)).

    Grundstücke, Gebäude, Beteiligungen, Wertpapiere, Firmenwert und Sammelposten sperren immer, ebenso jede Gutschrift zu einem Anlagegut.
- **Keine Anlagenart in Haben** gibt es für Gebäude, Grund und Boden, Beteiligungen und immaterielle Güter außer Software ([Grenzen](anlagen.md#grenzen)).

Außerdem lehnt Haben ab, wenn die Rechnungsnummer in Haben schon vergeben ist, wenn sich die Steuer aus den Positionen nicht centgenau nachbilden lässt ([Netto- oder Bruttopreise](rechnungen-gliederung.md#nettopreise-oder-bruttopreise)) oder wenn die Datei schon als Beleg in Haben liegt (dann bezahlst du dort).

Weiter mit [Schritt 4: Exporte ablegen](umzug-exporte.md).
