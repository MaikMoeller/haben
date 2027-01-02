---
title: "Anhänge ohne Beleg: Verträge und Abschläge"
description: >-
  Was mit AGB, Verträgen, Anschreiben und Abschlagsplänen passiert: „Kein Beleg?“, „In Vorlage übernommen“, „Abgelegt“
  und wie du daraus Dauerbelege machst.
---

# Anhänge, die kein Beleg sind

Mit der Rechnung kommen oft AGB, eine Widerrufsbelehrung, ein Lieferschein ohne Beträge oder das Prüfprotokoll zu einer E-Rechnung. Erkennt die [KI-Auslesung](belege-ki.md) so ein Dokument:

- **Am Beleg** steht „Laut KI kein Beleg:“ mit dem Grund, wenn die KI einen nennt.
- **In der Liste** steht „Kein Beleg?“ statt „Zu prüfen“; der Filter **Kein Beleg** zeigt sie, solange sie in keiner Vorlage stehen.
- **Mit Dauerbeleg:** Ein [Dauerbeleg](belege-dauerbelege.md) mit derselben Datei macht sie „In Vorlage übernommen“.
- **Übernommen** wird nur der Absender.

## Anschreiben ohne Rechnung

Das gilt auch für ein Anschreiben, das nur eine künftige Zahlung ankündigt. Beispiele sind eine Vertragsbestätigung, ein Willkommensschreiben oder ein Abschlagsplan mit Abschlag, Rate oder Vorschreibung ohne Entgelt und ohne ausgewiesene Steuer.

- **Keine eigene Rechnungsnummer:** Der genannte Betrag ist keine Ausgabe.
- **Kundennummer:** Die Vertrags- oder Kundennummer steht dann nicht als Rechnungsnummer am Beleg, wenn die KI sie auch als Vertrags-, Kunden- oder Zählernummer meldet.

Die Beitragsrechnung einer Versicherung bleibt ein Beleg, auch ohne Rechnungsnummer und für einen künftigen Zeitraum.

## Abschlagsplan: Wann er ein Beleg ist

| Abschlagsplan | Ergebnis |
| --- | --- |
| mit Entgelt und ausgewiesener Steuer | Beleg, auch ohne eigene Rechnungsnummer; die Beträge sind eine Ausgabe |
| mit Entgelt, ohne Steuer, mit eigener Rechnungsnummer | Beleg |
| mit Entgelt, ohne Steuer, ohne eigene Rechnungsnummer | Anschreiben |

Ein Plan mit Entgelt und ausgewiesener Steuer kann die Rechnung über die Abschläge sein (§ 14 Abs. 4 UStG mit § 31 Abs. 1 UStDV). Keine Steuer weist etwa ein Kleinunternehmer aus.

Eine Abschlagsrechnung bleibt ebenfalls ein Beleg:

- mit eigener Rechnungsnummer immer,
- mit der Vertrags- oder Kundennummer als Rechnungsnummer nur, solange die KI den Betrag nicht als künftige Forderung meldet.

## Hinweis „Angekündigter Abschlag“

Trägt ein Anschreiben, das nur eine künftige Zahlung ankündigt, doch eine eigene Rechnungsnummer, bleibt es ein Beleg. Am Beleg steht dann „Angekündigter Abschlag, keine abgerechnete Leistung“.

- **Denselben Hinweis** tragen der Abschlagsplan mit ausgewiesener Steuer und das Anschreiben zum ersten Abschlag, auch wenn die KI es als Beleg erfasst und seine Beträge vorschlägt.
- **Nur ein Hinweis:** Er sagt, dass darin keine Leistung abgerechnet ist, und ändert an der Einordnung nichts.
- **Jahresabrechnung:** Eine Jahres-/Verbrauchsabrechnung (Zeitraum-Abrechnung) trägt ihn nicht, auch wenn sie den künftigen Abschlag nennt.
- **Voraussetzung dafür:** Die KI hat eine Abrechnung mit mindestens einem nicht-null-Wert erkannt (Aufwand, Zahlung oder Saldo).

## Belegdatum aus dem Dateinamen

Hat ein Beleg den Hinweis „Laut KI kein Beleg“ und beginnt sein Dateiname mit einem gültigen Datum `JJJJ-MM-TT` (etwa `2022-07-06 Mietvertrag.pdf`), steht es als Belegdatum am Beleg. So hat ein Vertrag ohne Datum im Text gleich eines.

Bei einem gewöhnlichen Beleg zählt nur das gelesene Datum, nie der Dateiname.

## Vorlagegrundlage

Eine **Vorlagegrundlage** ist ein Beleg mit dem Hinweis „Angekündigter Abschlag, keine abgerechnete Leistung“ **oder** „Laut KI kein Beleg“ (etwa ein Vertrag, ein AGB-Heft oder ein Anschreiben), sobald ein [Dauerbeleg](belege-dauerbelege.md) mit derselben Datei besteht.

- **Status:** Er gilt als **In Vorlage übernommen**, wird nie gebucht; gebucht wird über den Dauerbeleg.
- **Statt Positionen:** „Abschlag laut Schreiben“, sofern ein positiver Betrag gelesen wurde.
- **Negativer Betrag:** Er steht unter „Betrag laut Schreiben“ mit dem Hinweis, dass das eine Gutschrift oder ein Lesefehler sein kann.

**Ausnahme Abrechnung:** Eine Jahres-/Verbrauchsabrechnung (Zeitraum-Abrechnung), bei der die KI mindestens einen nicht-null-Wert (Aufwand, Zahlung oder Saldo) erkannt hat, ist auch an einem Dauerbeleg mit derselben Datei nicht in Vorlage. Meldet die KI aber eine künftige Forderung ohne eigene Rechnungsnummer oder stuft sie das Dokument als Kein-Beleg ein, ist auch eine solche Abrechnung in Vorlage (Kein-Beleg-Regel oben, etwa Vertrag oder Anschreiben). Das Kein-Beleg-Flag der KI gilt auch mit eigener Rechnungsnummer.

## Abschlagszeilen und Belegangaben korrigieren

Die Zeilen für den Abschlag sind die gespeicherten Positionen des Belegs.

- **Privatanteil:** Eine Unterzeile („davon privat“, nach Fläche oder Prozentsatz) zählt zur Position: Die Rate ist betrieblicher Anteil plus Privatanteil.
- **Rohe KI-Auslesung:** Nur wenn der Beleg keine einzige gespeicherte Position hat, stammen die Zeilen aus der rohen KI-Auslesung. Das ist Altbestand aus der Zeit vor den Positionen, oder du hast die Positionen in **Belegangaben korrigieren** geleert und gespeichert.
- **Gleiche Raten:** Sind es gleich hohe positive Raten und ergeben sie den Betrag, steht die Anzahl daneben, etwa „(12 × 119,00 €)“.
- **Kein Buchen:** Einen **Buchen**-Knopf gibt es dort nicht.

Bei **In Vorlage übernommen** steht eingeklappt **Belegangaben korrigieren**:

| Gelesener Betrag | Wo |
| --- | --- |
| positiv | unter „Abschlag laut Schreiben“ |
| negativ | unter „Betrag laut Schreiben“ samt Hinweis „Gutschrift oder Lesefehler“ |
| keiner | unter der Karte „Vorlagegrundlage“ |

Darin lassen sich die Positionen ändern, etwa zwölf gleiche Abschläge statt eines Monatsbetrags.

- **Nur die Anzeige:** Gespeichert wird nur die Anzeige des Belegs. Der Dauerbeleg und seine Termine bleiben unberührt.
- **Gesperrt:** Gebucht wird weiterhin über den Dauerbeleg, und der Beleg bleibt gesperrt für Buchen und Löschen.

Bei einer „Kein Beleg?“-Vorlagegrundlage nimmt Speichern mit Beträgen den Hinweis „Laut KI kein Beleg“ weg; der Beleg ist danach wieder normal statt gesperrt.

Das gilt nur, wenn die Einstufung am Flag „kein Beleg“ hing. Hat die KI eine künftige Forderung oder einen Abschlag gemeldet, bleibt die Ableitung bestehen: Der Beleg bleibt **In Vorlage übernommen** und wird über den Dauerbeleg gebucht.

## Dauerbeleg anlegen oder Beleg ablegen

Legst du einen [Dauerbeleg](belege-dauerbelege.md) an oder hinterlegst eine neue Datei, deren Inhalt zu einem offenen Original mit dem Hinweis „Angekündigter Abschlag“ oder „Kein Beleg?“ passt, fragt Haben vor dem Speichern: „Dieser Beleg wird Vorlagegrundlage und danach gesperrt — jetzt sichten/korrigieren?“

- **Abbrechen:** Nichts wird gespeichert.
- **Trotzdem speichern:** Der Dauerbeleg entsteht, und das Original ist danach **In Vorlage übernommen**.
- **Keine Rückfrage:** Besteht schon ein Dauerbeleg mit derselben Datei oder ist das Original abgelegt, entfällt sie.

Außerdem gilt:

- **Echte Rechnung:** Sie bleibt „Zu prüfen“, auch wenn ihre Datei an einem Dauerbeleg hängt, etwa nach [**Als Dauerbeleg anlegen**](belege-dauerbelege.md#aus-einer-rechnung).
- **Ablegen:** Alternativ legst du ein Original unter **⋯ › Ablegen — kein Buchungsbeleg** ab; das lässt sich rückgängig machen.
- **Termin-Belege** sind nie Vorlagegrundlage.
- **Löschen:** Ein solches Original lässt sich nicht löschen, solange die Vorlage besteht.

**Als Vorlage anlegen:** Das geht, solange ein Beleg mit dem Hinweis „Angekündigter Abschlag, keine abgerechnete Leistung“ oder „Laut KI kein Beleg“ offen ist und an keiner Vorlage mit derselben Datei hängt.

1. Wähle im Menü **⋯** **Als Vorlage anlegen** (nur bei [eingeblendeten](einrichtung-fragen.md#bereiche-ausblenden) Dauerbelegen).
2. Haben öffnet das Formular eines Dauerbelegs, vorbelegt aus der Auslesung. Speichere es. Der Beleg ist dann **In Vorlage übernommen**.

Dabei gilt:

- **Vorbelegt:** Lieferant, Beträge samt Steuersatz, Kategorie und Beschreibung. Die Datei bleibt die des Belegs, ein zweiter Upload entfällt.
- **Anderer Steuersatz:** Dauerbelege kennen nur 19, 7 und 0 %. Weist der Beleg einen anderen Satz aus oder ist einer unleserlich, bleiben alle Beträge leer, und ein Hinweis nennt den Grund.
    - Du trägst Satz und Beträge selbst ein, ausländische Umsatzsteuer mit dem Bruttobetrag und **Nicht ausgewiesen**.
- **Fremdwährung:** Die Beträge stehen auf Euro umgerechnet im Formular, nicht die Zeilen der Auslesung in der Belegwährung.
    - Den Satz leitet Haben dort aus Netto und Steuer ab; passt keiner, etwa bei gemischten Sätzen, bleibt die Zeile leer, ebenso ohne lesbare Beträge.

Gelöscht oder gebucht wird nichts von selbst: Du [löschst](belege-stornieren.md#löschen) den Beleg oder legst ihn ab.

Trägst du bei „Laut KI kein Beleg“ Beträge ein und speicherst, fällt nur dieser Hinweis weg. Danach gilt er als Beleg, solange die KI keine künftige Forderung und keinen Abschlag gemeldet hat.

Sonst bleiben Hinweis und Einordnung stehen; an einem Dauerbeleg mit derselben Datei bleibt er „In Vorlage übernommen“ und wird über den Dauerbeleg gebucht.
