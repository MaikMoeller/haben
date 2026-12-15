---
title: "Entscheidung: Gewinnermittlung und Rechtsform trennen"
description: "Vorbereitung der Bilanzierung für Einzelunternehmen: Bilanz, Anlagenplan und gesellschaftsrechtliche Regeln getrennt entscheiden."
---

# Entscheidung: Gewinnermittlung und Rechtsform trennen

**Status:** umgesetzt in [PR #2978](https://github.com/Speicherstadt/haben/pull/2978), noch nicht gemergt.
**Bezug:** [#418](https://github.com/Speicherstadt/haben/issues/418), [Freigabe der Aufteilung](https://github.com/Speicherstadt/haben/issues/418#issuecomment-7580198296).

## Getrennte Fragen

| Frage | Zentrale Funktion | Verbraucher |
| --- | --- | --- |
| Wird der Gewinn mit Bilanz statt EÜR ermittelt? | `gewinnermittlungImJahr` | Abschluss, E-Bilanz, Bestandsvortrag, Eröffnung, EÜR-Sperren, Anzahlungsverfahren und Navigation |
| Folgt die gebuchte AfA dem Handelsplan mit gesonderter steuerlicher Überleitung? | `nutztHandelsplan` | Anlagen, IAB, Sonder-AfA und AfA-Auswertungen |
| Ist die Firma eine GmbH oder UG? | `isKapitalgesellschaft` | Körperschaftsteuer, Ausschüttungen, Hinterlegung, Gesellschafterverrechnung und Privatkontenverbot |

Die ersten beiden Funktionen stehen in `packages/core/src/gewinnermittlung.ts`. Ohne festgeschriebenen Einstieg behalten Einzelunternehmen und e.K. die EÜR. GmbH und UG bilanzieren weiterhin, die GbR bleibt unverändert. Die Firmendaten speichern Beginn und Ausgangslage gemeinsam; eine unvollständige Einstellung lässt die Datenbank nicht zu.

Beim Wechsel von der EÜR gilt die Bilanz ab dem 1. Januar des gewählten Jahres. Frühere Jahre bleiben EÜR. Beim direkten Einstieg einer bereits bilanzierenden Firma bezeichnet dieses Jahr dagegen den Beginn der Bücher in Haben; externe Vorjahre werden dadurch nicht zu EÜR-Jahren. Der direkte Einstieg darf vorhandene EÜR-Buchungen nicht umdeuten und erzeugt keinen Übergangsgewinn.

Buchungen werden nach ihrem Buchungstag eingeordnet, Anzahlungen nach dem ursprünglichen Rechnungsdatum. Gespeicherte Verfahren alter Rechnungsketten bleiben erhalten. Die BWA lehnt Zeiträume über einen Methodenwechsel ab und lässt einen Vergleich mit einem anders ermittelten Vorjahr samt Erklärung weg.

Bestandsvorträge beginnen bei der geprüften Eröffnung in Haben. Ältere EÜR-Salden werden nicht zusätzlich vorgetragen. Ergebnis, Entnahmen und Einlagen laufen beim Einzelunternehmen ins variable Inhaberkapital (DATEV 2026: SKR03 0881, SKR04 2011); GmbH und UG behalten ihren bisherigen Ergebnisvortrag.

Ein gemeinsamer Wahrheitswert darf keine unterschiedlichen Regeln mehr bündeln: Die Jahreserklärung entscheidet über EÜR und Körperschaftsteuer getrennt, der Abgabevermerk über E-Bilanz und Hinterlegung, der DATEV-Abschluss über Bilanzbericht und Gesellschaftsteuern. Navigation und Schnellsuche trennen Jahresabschluss und Ausschüttungen. Bei manuellen Buchungen bleibt das Privatkontenverbot eine Rechtsformregel; EÜR-Kontenzuordnung und Eröffnungsfähigkeit hängen an der Gewinnermittlung.

Anlagen brauchen eine eigene Frage: Eine Bilanz allein sagt noch nicht, ob Haben den Handels- oder Steuerplan bucht. Der Wechsel der Gewinnermittlung darf deshalb weder Sonder-AfA noch IAB oder private Fahrzeugnutzung durch einen pauschalen Rechtsformersatz verändern.

## Grenzen der weiteren Teile

Die Rechtsform bleibt beim Wechsel erhalten. Jahresmodell und Inhaberkapital werden vor Übergangseröffnung und Einzelunternehmer-Taxonomie umgesetzt. Körperschaftsteuer, Ausschüttungen und Hinterlegung werden nicht durch die Bilanzfreischaltung zugelassen.

Für die Übergangseröffnung gilt der abgestimmte Ablauf: Erst das letzte EÜR-Jahr abschließen (EÜR vermerkt oder Jahr gesperrt), dann den Eröffnungsentwurf festschreiben. Die vorhandene Jahressperre schützt die früheren Buchungstage; es gibt keine zusätzliche Tagessperre. Solange das Vorjahr offen ist, bleibt der Entwurf neu erzeugbar.

Offene Anzahlungen brauchen vor der Freischaltung einen Übergangstest je Richtung. Ihr Bestand steht im Eröffnungsentwurf, die bereits in der EÜR erfasste Einnahme oder Ausgabe im Übergangsgewinn. Bestehende Rechnungsketten behalten ihr gespeichertes Verfahren. Die Aufstellung folgt der amtlichen Anlage zu R 4.6 EStR und der Abstimmung im Issue.

## Eröffnungsentwurf und Festschreibung

Die neue Ereignistabelle hält Ausgangslage, geprüfte Bestände, begründete Übergangskorrekturen fest. Der vorhandene Audit-Trigger zeichnet den Akteur auf; Änderungen, Löschen und TRUNCATE werden abgewiesen. Ein isoliertes Storno ihrer Eröffnungsbuchung ist ebenfalls gesperrt.

Ein Entwurf gehört zu einer wiederholbaren Datenbank-Momentaufnahme. Vor dem Festschreiben sperrt Haben zuerst die Kasse und dann die Audit-Kette und prüft den Datenstand erneut. Eine parallele Buchung oder geänderte Firmendaten machen den Entwurf ungültig. Eröffnung, Jahressperre des vermerkten EÜR-Vorjahres, Ereignis und Methodenbeginn werden in einer Transaktion gespeichert.

Eine Eröffnung ohne Bestände braucht keine künstlichen Journalzeilen. Ihr dokumentierter Beginn wird von derselben Prüfung wie eine gewöhnliche Eröffnung berücksichtigt. Die geprüfte Kasse ersetzt den bisherigen EÜR-Kassenbestand, statt als weitere Einlage dazugezählt zu werden.


Einkommensteuer, Mein-ELSTER-Übernahme, Vorauszahlungsprognose und SGE-Berichtsteil der E-Bilanz verwenden denselben steuerlichen Bilanzgewinn. Die Prognose rechnet die feststehende Übergangskorrektur nicht hoch. Beim Einzelunternehmen ist der bereits gebuchte Steuerplan die Grundlage; die für GmbH/UG nötige Überleitung von Handels- auf Steuer-AfA würde Sonder-AfA und IAB sonst doppelt berücksichtigen.

Die amtlichen Taxonomien 6.9 und 6.10 liefern separate Auszüge für `legalFormEU`, einschließlich Privatkapital und steuerlicher Gewinnermittlung. Rechtsformfremde Positionen werden vor dem Export abgewiesen. Bestehende Kapitalgesellschaften behalten ihre bisherige Auswahl.

Der Methodenbeginn wird ausschließlich über den geprüften Einstieg festgeschrieben; er ist kein frei änderbares Feld der Firmendaten. Übergangstests decken erhaltene und geleistete Anzahlungen, spätere Leistung, Storno und Rückzahlung ab.

## Übergangsgewinn ohne Verteilung

[Abstimmung vom 11. Dezember 2026](https://github.com/Speicherstadt/haben/issues/418#issuecomment-7633108008): Haben weist die vollständige Übergangskorrektur im Wechseljahr getrennt vom laufenden Bilanzgewinn aus. Haben verteilt sie nicht auf spätere Jahre. Einen Antrag auf Verteilung über zwei oder drei Jahre nach R 4.6 EStR stellt der Nutzer in Mein ELSTER.

Erhaltene Altanzahlungen werden im Eröffnungsbestand abgegrenzt; spätere Buchungen ergänzen nur die Differenz zum bisherigen Rechnungsverfahren. Alte Belege und ihre Verfahrensmarker bleiben unverändert. Spätere Bilanzumbuchungen dürfen die Zahlungsgrundlage der abgeschlossenen EÜR nicht verändern. Eine geleistete Warenanzahlung ohne strukturiertes Nebenbuch wird als geprüfter Bestand ergänzt, samt begründeter Hinzurechnung des früheren EÜR-Abzugs.

Beim Umsatzsteuer-Übergangstest bleiben bei offener Kundenforderung von 119,00 € und Lieferantenschuld von 47,60 € die Steuerbestände von 19,00 € bzw. 7,60 € getrennt erhalten. Sind sie noch nicht bezahlt und noch nicht in der EÜR berücksichtigt, ergibt die geprüfte Korrektur 60,00 €. Bei Ist-Versteuerung entsteht die Umsatzsteuer auf die Forderung erst mit der späteren Zahlung, bei Soll bereits vorher; die spätere Zahlung löst keinen zweiten Bilanzgewinn aus. Abweichende frühere Zahlungen oder steuerliche Ansätze sind einzeln zu prüfen.
