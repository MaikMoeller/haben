---
title: "Rechnungsnummern und Kundennummern"
description: >-
  Format, Zähler und nächste Nummer für Rechnungen, Angebote, Auftragsbestätigungen und Lieferscheine sowie
  die Kundennummern festlegen.
---

# Rechnungs- und Kundennummern

## Rechnungsnummern

Rechnungsnummern haben ab Werk die Form `JAHR-NNN`, zum Beispiel `2026-034`; das Format lässt sich ändern ([Nummernformat](#nummernformat)). Fortlaufend und ohne Lücken außer den unten genannten Sprüngen sollen die Nummern sein, damit das Finanzamt bei einer Prüfung sieht, dass keine Rechnung fehlt.

- **Zähler:** beginnt jedes Jahr neu, wahlweise jeden Monat neu, oder läuft weiter (siehe [Zähler](#zähler)); eigene Belege werden nach dem Belegdatum eingeordnet, übernommene Fremdrechnungen im eigenen Nummernformat nach ihrer Nummer.
- **Vergabe:** erst beim Festschreiben, in derselben Transaktion wie PDF, XML und Buchung. Schlägt dabei etwas fehl, wird keine Nummer verbraucht. Entwürfe haben noch keine Nummer, deshalb entstehen keine Lücken.
- **Rechnungen aus einem Fremdsystem** im selben Format: Übernimmst du eine mit einer höheren Nummer, springt der Zähler ihres Kreises dahinter: das Jahr in ihrer Nummer, bei durchlaufendem Zähler der eine Kreis, beim Zähler je Kunde der Kreis der Kundennummer in der Nummer ([Rechnungen aus einem Fremdsystem](rechnungen-fremdsystem.md#nummer)).

    Die übersprungenen Nummern sind eine Lücke wie beim Setzen der nächsten Nummer, zulässig wie unter [Zähler](#zähler). Den Sprung hält das Audit-Protokoll mit der übernommenen Rechnung fest.

Unter **Einstellungen › Rechnungen › Rechnungsnummern** siehst du die nächste Nummer des laufenden Jahres oder Monats, bei durchlaufendem Zähler die nächste überhaupt; darunter dasselbe für Angebote, [Auftragsbestätigungen und Lieferscheine](auftragsbestaetigungen.md#auftragsbestätigungen).

- **Aus Lexware Office oder sevDesk:** Trag unter **Rechnungsnummern** die nächste laufende Nummer ein
    (z. B. `35`, wenn die letzte Rechnung `2026-034` war); bei den anderen Belegarten ebenso in ihrem Abschnitt. Die letzte Nummer aus Lexware Office zeigt dir auch der [Abgleich je Jahr](umzug-abgleich.md#rechnungsnummern-weiterzählen).
- **Nur vorwärts:** Der Wert muss größer sein als die zuletzt vergebene Nummer; zurücksetzen geht nicht.

### Nummernformat

Unter **Einstellungen › Rechnungen › Nummernformat** legst du fest, wie die Nummern von Rechnungen, Angeboten, Auftragsbestätigungen und [Lieferscheinen](lieferscheine.md#lieferscheine) aufgebaut sind, etwa mit eigenem Präfix. Ab Werk sind es `{JJJJ}-{NNN}` (`2026-034`), `AN-{JJJJ}-{NNN}` (`AN-2026-007`), `AB-{JJJJ}-{NNN}` (`AB-2026-012`) und `LS-{JJJJ}-{NNN}` (`LS-2026-003`).

| Platzhalter | Wird zu |
| --- | --- |
| `{JJJJ}` | Jahr des Belegdatums, z. B. `2026` |
| `{JJ}` | dasselbe zweistellig, z. B. `26` |
| `{MM}` | Monat des Belegdatums zweistellig, z. B. `10` |
| `{N}` bis `{NNNNNN}` | laufende Nummer mit mindestens so vielen Stellen, vorne mit Nullen aufgefüllt; mehr Stellen werden nie abgeschnitten |
| `{KUNDENNR}` | Kundennummer des Kunden, z. B. `K-0001`; nie direkt neben der laufenden Nummer |

Beispiele: `RE-{JJJJ}-{NNNN}` ergibt `RE-2026-0034`, `R{JJ}{NNN}` ergibt `R26034`, `RE-{JJJJ}-{MM}-{NNNN}` ergibt `RE-2026-10-0034`, `RE-{KUNDENNR}-{NNN}` ergibt `RE-K-0001-034`.

- Jahr und Monat kommen aus dem Belegdatum, nicht aus dem Tag des Festschreibens: Eine Rechnung mit manuell eingetragenem 31. Oktober, die du am 2. November festschreibst, heißt `RE-2026-10-…`. Die Überschrift im Editor zeigt die voraussichtliche Nummer schon so.
- Die laufende Nummer muss genau einmal vorkommen. Beginnt der Zähler jedes Jahr neu, gehört auch das Jahr dazu, erst damit bleibt jede Nummer eindeutig (§ 14 Abs. 4 Nr. 4 UStG); der Monat allein reicht nicht.
- Mit `{KUNDENNR}` braucht der Kunde eine Kundennummer aus Buchstaben, Ziffern, Bindestrich, Unterstrich und Punkt; fehlt sie oder enthält sie andere Zeichen, schreibt Haben den Beleg nicht fest und sagt es. Mit dem Zähler je Kunde (unten) ist `{KUNDENNR}` Pflicht.
- Die Nummer muss auch im [DATEV-Belegfeld 1](exporte-datev.md#datev-export-für-die-steuerberatung) eindeutig bleiben, das manche Zeichen weglässt; sonst lehnt Haben sie ab.
- Außerhalb der Platzhalter gehen Buchstaben, Ziffern, Bindestrich, Unterstrich und Punkt, insgesamt höchstens 30 Zeichen. Leerzeichen und Schrägstrich gehen nicht, weil die Nummer auch im Dateinamen und im Verwendungszweck steht.
- Unter dem Feld steht ein Beispiel oder, was am Format nicht passt.

#### Zähler

Neben jedem Format wählst du je Belegart, wie der Zähler läuft:

| Zähler | Verhalten |
| --- | --- |
| beginnt jedes Jahr neu (ab Werk) | Im Januar wieder bei 1: `RE-2026-0412`, dann `RE-2027-0001`. Das Jahr muss im Format stehen. |
| beginnt jeden Monat neu | Im Folgemonat wieder bei 1: `RE-2026-11-0042`, dann `RE-2026-12-0001`. Bei allen Belegarten müssen `{MM}` und `{JJ}` oder `{JJJJ}` im Format stehen. |
| läuft weiter | Über den Jahreswechsel hinweg: `RE-2026-12-0412`, dann `RE-2027-01-0413`. Das Jahr im Format ist frei, `RE-{NNNN}` geht auch. |

Alle drei Varianten sind zulässig; eine Rechnungsnummer muss nur einmalig sein (UStAE 14.5 Abs. 10).

- **Auf „läuft weiter“ umschalten:** Haben übernimmt den bisherigen Zählerstand und zählt dahinter weiter; die nächste Nummer kannst du danach im Abschnitt der Belegart setzen, etwa auf die nächste aus sevDesk oder Lexware Office: Mit dem Format `AB{NNNN}` folgt auf `AB0646` dort `AB0647` in Haben.
- **Monatszähler:** Die Auswahl gibt es bei allen Belegarten nur mit `{MM}` und einem Jahresplatzhalter. Entfernst du einen davon, stellt Haben den jeweiligen Zähler auf „beginnt jedes Jahr neu“ zurück.
- **Beim Einschalten des Monatszählers:** Haben übernimmt passende Nummern aus bereits festgeschriebenen Rechnungen, Angeboten, Auftragsbestätigungen und Lieferscheinen. Eine von Hand gesetzte nächste Nummer wird nicht übernommen und muss danach erneut gesetzt werden. Bereits gespeicherte Monatszählerstände bleiben erhalten.
- **Zurück auf „beginnt jedes Jahr neu“:** geht nur mit dem Jahr im Format; der Zähler des Jahres steht dann, wo er vor dem Umschalten stand. Ergibt das eine schon vergebene Nummer, meldet Haben sie wie bei einem Formatwechsel (unten).
- Storno und Korrektur zählen im selben Kreis wie Rechnungen.
- **Eigener Zähler je Kunde** gibt es für Rechnungen und Angebote, mit beiden Zähler-Arten: Jeder Kunde zählt in einem eigenen Kreis, das Format braucht dann `{KUNDENNR}`.

    Beim Einschalten übernimmt der Kundenkreis den höchsten Zählerstand seiner bisherigen Belege und der übernommenen Fremdrechnungen mit seiner Kundennummer in der Nummer, sonst beginnt er bei 1; die nächste Nummer steht auf der Seite des Kontakts. Die Kundennummer muss über alle Kontakte eindeutig sein und ist gesperrt, sobald ein Beleg in ihrem Kreis festgeschrieben ist.
- Das Format gilt für alles, was ab dann festgeschrieben wird; schon vergebene Nummern bleiben, wie sie sind. Der Zähler läuft beim Wechsel weiter.
- Ergibt das neue Format eine Nummer, die es schon gibt, schreibt Haben nicht fest, sondern meldet „Die Nummer … ist schon vergeben“; der Zähler bleibt stehen. Das passiert nur bei sehr ähnlichen Formaten.
- Der Bankabgleich findet die Nummer im Verwendungszweck in jedem Format.

## Kundennummern

Unter **Einstellungen › Rechnungen › Kundennummern** legst du ein Format fest, mit dem Haben beim Anlegen eines Kunden ohne eigene Nummer die nächste Kundennummer vergibt (reine Lieferanten bekommen keine), etwa `K-{NNNN}` → `K-0001`.

- Platzhalter wie beim [Nummernformat](#nummernformat); das Jahr ist hier nicht nötig, `{KUNDENNR}` gibt es nicht.
- **Nächste laufende Nummer** setzt den Zähler (mindestens 1). Nummern, die ein Kontakt schon trägt (von Hand oder aus einem Import), überspringt Haben; lückenlos müssen Kundennummern nicht sein.
- Bleibt das Format leer, trägst du Kundennummern von Hand ein.
- Das gilt auch für Kontakte, die über die [REST-API](api-kontakte.md) angelegt werden.
