---
title: "Welche Umsätze Haben abruft, Konflikte und Fehler"
description: >-
  Ab wann der automatische Abruf Umsätze holt, was bei vorgemerkten Umsätzen gilt, wie du Konflikte klärst und Fehler
  behebst.
---

# Welche Umsätze abgerufen werden

Jeder Abruf wird wie eine Datei als Import gespeichert, mit Zeitraum und Kontostand. Die Bank zählt jeden Zugriff ohne dich; deshalb ruft Haben im Hintergrund höchstens einmal in 20 Stunden ab, auch nach einem Fehler. Scheitert über Enable Banking der erste Abruf eines Kontos, folgt ein weiterer Versuch schon beim nächsten stündlichen Lauf.

## Ab welchem Tag

- **Neues Konto:** ab dem 1. Januar des laufenden Jahres oder ab dem Tag unter **Umsätze abrufen ab**.

    Manche Banken geben nur etwa 90 Tage zurück; dann holt Haben die letzten 89 Tage, nie aber Tage vor dem gewählten, und vermerkt das im [Abrufprotokoll](bank-konten.md#abrufprotokoll). Ältere Umsätze importierst du als Datei.
- **Konto schon per Datei importiert:** Der erste Abruf beginnt am Tag nach dem letzten vorhandenen Umsatz, höchstens aber heute ([Datei und Abruf mischen](bank-dubletten.md#datei-und-abruf-mischen)); Umsätze mit einem Datum nach heute meldet der Dateiimport als Hinweis.

    Lehnt die Bank diesen Zeitraum ab, meldet Haben einen Fehler, statt eine Lücke zu lassen.
- **Folgeabrufe** beginnen sieben Tage vor dem letzten Abruf, damit spät gebuchte Umsätze ankommen; schon abgerufene erkennt Haben wieder. Eine Datei verschiebt den Beginn nur, wenn sie lückenlos an den letzten Abruf anschließt ([Datei und Abruf mischen](bank-dubletten.md#datei-und-abruf-mischen)).
- **FinTS:** Was die Bank vor dem ersten Tag eines Kontos mitliefert, übernimmt Haben nicht und nennt die Zahl nach dem Abruf und im [Abrufprotokoll](bank-konten.md#abrufprotokoll). Der erste Tag ist „Umsätze abrufen ab“, ohne gespeicherten Tag (Vorgabe 1. Januar) der Beginn des ersten Abrufs; davor fragt auch kein Folgeabruf. Bei der Vorgabe gilt das nicht für Konten, die schon vor diesem Stand abgerufen wurden.
- **Zustimmung erneuert:** Der Abruf macht dort weiter, wo er aufgehört hat. Ein Konto, das noch nie abgerufen wurde, beginnt an dem Tag, den du beim Verbinden unter **Umsätze abrufen ab** gewählt hast; einen anderen wählst du über **Bank hinzufügen**.

Bei FinTS hängt der gespeicherte Zeitraum vom gemeldeten Kontostand ab.

- Mit passendem Endsaldo endet der Zeitraum an dessen Stichtag. Er beginnt am passenden Anfangsstichtag der Bank, sonst mit der ersten gelieferten Buchung.
- Ohne Buchungen bleibt der angefragte Beginn erhalten, damit er weiter gilt, wenn du das Konto erneut auswählst.
- Ohne passenden Endsaldo bleibt der angefragte Zeitraum erhalten.

## Vorgemerkte Umsätze

- **Anzeige:** Vorgemerkte Umsätze stehen grau über der Liste, soweit die Bank sie nennt, mit dem Stand des letzten Abrufs. Du kannst sie suchen und nach Zeitraum filtern, aber nicht zuordnen; in Kontostand, Auswertungen und Bankdateien des Exports fehlen sie.
- **Ersetzen:** Jeder Abruf ersetzt sie: Was die Bank bucht, wird ein normaler Umsatz, was sie verwirft, verschwindet.
- **Vorgemerktes kann fehlen:** Über FinTS nennt es nur eine Bank, die CAMT schickt. Läuft die Zustimmung ab oder lehnt die Bank den Zugang ab, entfernt Haben es bis zum nächsten gelungenen Abruf.

    Bei FinTS genügt dafür ein abgelehnter Abruf oder eine TAN beim Abruf im Hintergrund oder durch den KI-Assistenten.

    Wechselst du den Anbieter des Abrufs, fehlt es bis zum ersten gelungenen Abruf. Eine ältere Vormerkung kann bis zur Buchung fehlen, wenn die Bank auch Vorgemerktes auf den abgefragten Zeitraum beschränkt.
- **Vorgemerktes und Dateien:** Importierst du bei bestehender Verbindung eine Datei mit dem gebuchten Umsatz, steht er bis zum nächsten Abruf doppelt da, gebucht und vorgemerkt.
- **Vorgemerktes im Änderungsprotokoll:** Dort stehen Konto, Tag, Betrag und Zeitpunkt, auch wenn die Bank den Umsatz verwirft. Gegenseite, IBAN und Zweck speichert das Protokoll nicht.

## Was nie oder nicht abgerufen wird

- **Stornierte und abgelehnte Umsätze** kommen nie.
- **Kontostand:** der gebuchte Saldo der Bank, nie der verfügbare mit Vormerkungen oder Kreditlinie.
- **Nicht abgerufen** werden Konten ohne IBAN, etwa Kreditkarten, und Konten in Fremdwährung, weil Haben nur in Euro bucht.

## Konflikt klären

Liefert die Bank einen schon übernommenen Umsatz mit anderem Betrag oder Buchungstag, ändert Haben den gespeicherten nicht und übernimmt für dieses Konto nichts mehr, bis du entschieden hast; die anderen Konten laufen weiter.

An Karte und Zeile steht **Konflikt**.

**Klären** im Hinweis über der Liste oder an der Zeile unter **Verbindungen** zeigt den bisherigen Umsatz mit seiner Zuordnung neben dem neuen, mit zwei Wegen. Überschrieben wird nie, und zurücknehmen lässt sich die Entscheidung nicht.

- **Bisherigen Umsatz behalten:** Haben merkt sich die neuen Angaben und legt nichts an.
- **Als weiteren Umsatz übernehmen:** Haben legt den gelieferten Umsatz zusätzlich an. Der bisherige bleibt mit seinen Zuordnungen stehen; beide zeigen einen Hinweis auf den anderen.

Danach übernimmt der nächste Abruf das Konto wieder.

Besteht die Kennung der Bank nur aus Tag und laufender Nummer, gibt es keinen Konflikt: Haben erkennt den Umsatz [am Inhalt](bank-dubletten.md#dubletten). Ändert die Bank Betrag, Buchungstag, Gegen-IBAN oder Verwendungszweck, legt Haben ihn neu an; der bisherige bleibt.

## Wenn etwas schiefgeht

### „Fehlgeschlagen“ mit „HTTP 4…“, nur ein Konto steht

Haben hat für dieses Konto nichts übernommen; der nächste Abruf versucht es noch einmal. Die Meldung steht auch im [Abrufprotokoll](bank-konten.md#abrufprotokoll). Was bei „HTTP 429“ gilt, steht [weiter unten](#andere-meldungen-und-status).

- **„HTTP 408“ oder „HTTP 400“ in der Meldung:** Meist ist die Bank gerade ausgefallen; bei einem Folgeabruf nichts tun.

    War es der erste Abruf des Kontos, eilt es: Viele Banken geben Umsätze, die älter als 90 Tage sind, [nur etwa eine Stunde nach der Anmeldung](https://enablebanking.com/docs/faq/#why-is-only-90-days-of-transactions-history-available) heraus.
    - **In dieser Stunde:** **Jetzt abrufen**. Haben versucht es auch selbst beim nächsten stündlichen Lauf noch einmal, danach erst am nächsten Tag.
    - **Später, solange die Meldung kommt:** unter **Einstellungen › Bank** **⋯ › Neu anmelden**, damit beginnt die Stunde neu.
    - **Nennt das Abrufprotokoll einen späteren Beginn:** die fehlenden Tage als Datei importieren, wie im nächsten Punkt.
- **„Die Bank gibt Umsätze aus diesem Zeitraum nicht heraus“, „HTTP 422“, oder die Meldung bleibt:** Meist ist der Zeitraum zu lang. Nur die fehlenden Tage exportieren und als Datei importieren; meldet Haben ausgelassene Buchungen, **Trotzdem übernehmen** wählen ([Datei nach dem Stichtag](bank-dubletten.md#datei-und-abruf-mischen)). Löschen lassen sich importierte Umsätze nicht. Der nächste Abruf beginnt nach dem letzten Umsatz der Datei.
- **„Dieses Konto gibt es bei der Bank nicht …“ oder „HTTP 404“:** unter **Einstellungen › Bank** **⋯ › Neu anmelden** und das Konto bei der Bank wieder freigeben. Gibt es das Konto nicht mehr, [stilllegen](bank-konto-entfernen.md#konto-stilllegen).

### „Negativer Betrag … bei einem Eingang“, nur ein Konto steht

Bei einem Umsatz der Bank widersprechen sich Richtung und Vorzeichen. Damit kein falscher Betrag entsteht, übernimmt Haben für dieses Konto nichts.

- **Liefert die Bank den Umsatz weiter so:** die fehlenden Tage bis einschließlich dieses Umsatzes als Datei importieren, wie oben.
- **Ist er erst vorgemerkt:** abwarten, bis die Bank ihn bucht oder streicht.

### Andere Meldungen und Status

| Status | Was du tust |
| --- | --- |
| „nicht erreichbar“, „antwortet nicht“ oder „HTTP 5…“ in der Meldung | Nichts: Der nächste planmäßige Abruf versucht es wieder. War es der erste Abruf eines Kontos, wie oben bei „HTTP 408“. |
| „HTTP 429“ in der Meldung | Nichts: Der nächste planmäßige Abruf versucht es wieder. **Jetzt abrufen** lohnt sich erst nach [etwa sechs Stunden](https://enablebanking.com/docs/faq/#why-am-i-getting-429-response-code-are-there-rate-limits-for-the-api); viele Banken erlauben nur vier Abrufe am Tag, und dieser zählt mit. War es der erste Abruf eines Kontos, nach diesen sechs Stunden wie oben bei „HTTP 408“. |
| **Abgelaufen** | Zustimmung abgelaufen oder widerrufen: **Neu anmelden**. Scheitert auch das mit „Enable Banking lehnt den Zugang ab“, Application ID und Schlüssel unter **Einstellungen › Bank** [neu eintragen](installation-bankabruf.md#kontoabruf-enable-banking). |
| **Fehlgeschlagen** an einem Konto | Der Grund steht dabei. Ist er oben genannt, gilt, was dort steht; sonst versucht **Jetzt abrufen** es sofort wieder. |
| **Fehlgeschlagen** an einer Zeile „kein Konto in Haben“ | Das Verbinden hat nicht geklappt, der Grund steht dabei: **Neu anmelden**. |

Die Zeile „kein Konto in Haben“ verschwindet, sobald ein neuer Versuch bei derselben Bank mit derselben Kontoart gelingt. Scheitert er wieder, ersetzt er sie.
