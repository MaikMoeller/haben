---
title: "Lieferscheine schreiben und gesammelt abrechnen"
description: >-
  Lieferscheine zur Auftragsbestätigung, zur Rechnung oder allein anlegen, stornieren, korrigieren und mehrere in einer Rechnung abrechnen.
---

# Lieferscheine

Mit einem Lieferschein hältst du fest, was du geliefert hast. Er zeigt keine Preise und bucht nichts.

## Lieferschein anlegen

Lieferscheine legst du an einer festgeschriebenen Auftragsbestätigung an, beliebig viele, etwa für Teillieferungen, an einer festgeschriebenen Rechnung oder ohne beides (unten).

Entwürfe legt auch eine Integration über die [REST-API](api-lieferscheine.md#lieferscheine) an; die zu einer Rechnung schreibt sie mit eigenem Recht auch [fest](api-lieferscheine.md#lieferschein-zur-rechnung):

- **Entwurf:** Er übernimmt die Positionen mit der noch offenen Menge und als Kopf- und Fußtext die [Standard-Textbausteine](rechnungen-texte.md#standard-je-belegart).

    Überschriften und Textzeilen der Bestätigung kommen mit; du siehst sie in der Vorschau und änderst sie hier nicht.

    Datum, Lieferdatum, Lieferanschrift (ab Werk die der Bestätigung), Mengen, je Position mit **Beschreibung ergänzen** etwa Seriennummern, den Kopftext über den Positionen (etwa „Ihr Abruf 4711“) und den Fußtext änderst du bis zum Festschreiben; eine Position mit Menge 0 steht nicht darauf. Mehr als offen geht, mit einem Hinweis.
- **Entwurf speichern** und **Festschreiben** stehen im Seitenkopf, am Handy in der Leiste unten, **Entwurf löschen** im Menü **⋯** daneben.

    **Vorschau** zeigt den Lieferschein, wie du ihn gerade eingibst, angeheftet oder als Überblendung wie bei der [Rechnung](rechnungen-entwurf.md#vorschau), ohne Gestaltung. **Entwurf speichern** geht erst mit Änderungen. Bei [ungespeicherten Änderungen](rechnungen-entwurf.md#ungespeicherte-änderungen) fragt Haben vor dem Verlassen nach.
- **Festschreiben** gibt die nächste Nummer, ab Werk `LS-2026-001` ([Nummernformat](einrichtung-nummern.md#nummernformat)), und speichert das PDF.

## Stornieren und korrigieren

Ein festgeschriebener Lieferschein lässt sich weder ändern noch löschen: Du stornierst oder korrigierst ihn, das Original bleibt.

- **Stornieren** hebt die Lieferung auf: Der Lieferschein bleibt mit seinem PDF erhalten, ist als storniert erkennbar und zählt nicht mehr als geliefert.
- **Korrigieren** legt einen neuen Lieferschein mit denselben Mengen an, den du vor dem Festschreiben änderst; festgeschrieben verweist er auf den alten und zählt statt seiner.

    Wird eine Korrektur storniert, bleibt auch der ersetzte Lieferschein unwirksam; die Mengen sind offen und für eine neue Lieferung legst du einen neuen Lieferschein an. Ist die Auftragsbestätigung [storniert](auftragsbestaetigungen.md#stornieren), gibt es keinen neuen; die Mengen gelten dann als storniert.

## Geliefert und Lieferstand

- Als **geliefert** zählt nur, was auf festgeschriebenen Lieferscheinen steht, die weder storniert noch ersetzt sind.

    Ist zu einem Angebot ein solcher Lieferschein festgeschrieben, lässt sich „angenommen“ nicht mehr zurücknehmen.
- **Lieferstand:** Die Bestätigung zeigt je Position die bestätigte, gelieferte und offene Menge. Im Seitenkopf und in der Liste steht **Nicht geliefert**, **Teilgeliefert** oder, sobald an keiner Position mehr etwas offen ist, **Geliefert**; nach dem [Storno der Bestätigung](auftragsbestaetigungen.md#stornieren) **Storniert** oder **Rest storniert**.

## Ohne Auftragsbestätigung

Ohne Auftragsbestätigung, etwa für ein Leih- oder Vorführgerät, legst du einen Lieferschein mit **Neuer Lieferschein** unter **Verkauf › Lieferscheine** an.

Er geht an einen **Kunden aus den Kontakten**, mit seiner Lieferanschrift, oder an einen **Empfänger ohne Kontakt**, den du nur für diesen Lieferschein eintippst.

Bei einem Kunden gilt die Sprache aus dem Kontakt, für einen Empfänger ohne Kontakt ist der Lieferschein auf Deutsch.

- Die Positionen trägst du frei ein oder wählst einen Artikel, jede mit einer Menge über 0.
- Wie in der Rechnung verschiebst du sie am Griff vorn, auch mit der Tastatur, und gliederst sie mit **Überschrift** und **Textzeile**.
- Eine Rückgabe vermerkst du in der Beschreibung der Position oder im Fußtext.

Nummer, Vorschau, Entwurf löschen, Festschreiben, Stornieren und Korrigieren sind beim Lieferschein ohne Auftragsbestätigung wie oben, nur zählt keine Menge als geliefert.

Enthält das Nummernformat der Lieferscheine `{KUNDENNR}`, geht er nur an einen Kunden aus den Kontakten: Ohne Kundennummer bekäme er keine Nummer.

## Aus einer Rechnung

Aus einer Rechnung legt **Lieferschein anlegen** im Abschnitt **Lieferscheine** der festgeschriebenen Rechnung einen solchen Entwurf an, mit ihren Positionen ohne Preise und ihrer Gliederung, ihrem Kunden und ihrer Lieferanschrift; Lieferdatum ist das Leistungsdatum der Rechnung, bei einem Leistungszeitraum dessen Ende.

- Die Positionen änderst du wie beim Lieferschein ohne Bestätigung, auch hier zählt keine Menge als geliefert.
- Liegt das Lieferdatum in einem anderen Monat als die Leistung auf der Rechnung, weist Haben am Feld und vor dem Festschreiben darauf hin, sperrt aber nicht.

    Die Rechnung muss den Zeitpunkt der Lieferung nennen, der Kalendermonat genügt ([§ 14 Abs. 4 Satz 1 Nr. 6 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html), [§ 31 Abs. 4 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__31.html)). Der Hinweis entfällt bei einer Anzahlung und bei einer übernommenen Rechnung ohne Leistungszeitraum.
- Ist das Datum auf der Rechnung falsch, stornierst du sie und schreibst eine neue. **Ersatzrechnung erstellen** passt dafür nicht, sie behält den [Leistungszeitraum](rechnungen-korrigieren.md#rechnung-für-dieselbe-leistung-austauschen). Für Schlussrechnungen gelten [eigene Regeln](rechnungen-abschlaege.md#abschlags--und-schlussrechnung).
- Zu einer Rechnung kann es mehrere geben; die Karte zeigt sie alle mit Status, Storno und Ersatz.

## Liste und PDF

Festgeschriebene Lieferscheine haben in der Liste **PDF herunterladen**, **Drucken** und, wo der Browser es kann, [**Teilen**](rechnungen-liste.md#teilen), Entwürfe **Entwurf löschen** im Menü `⋯`.

Alle Lieferscheine stehen unter **Verkauf › Lieferscheine**: Entwürfe zuerst, dann die festgeschriebenen, die neuesten zuerst, jeder mit Kunde, Lieferdatum, Bezug (Auftragsbestätigung oder Rechnung) und Status.

Die Suche nimmt Nummer, Kunde oder Nummer des Bezugs. Dazu filterst du nach **Zeitraum** (Lieferdatum) und Stand; durch eine Korrektur ersetzte Lieferscheine stehen nur unter **Alle**.

Das PDF zeigt den Kopftext, Positionen mit Menge und Text, ohne Preise, und ein Feld für die Empfangsbestätigung, solange die [Gestaltung](beleggestaltung-logo.md#logo-und-blatt) es nicht abschaltet. Außerdem stehen darin:

- der Bezug auf Auftragsbestätigung oder Rechnung und deren [Referenznummern](rechnungen-angaben.md#referenznummern) (beides entfällt ohne Bezug),
- die [Lieferanschrift](rechnungen-angaben.md#lieferanschrift),
- das Lieferdatum oder, solange es wie ab Werk das Ende des Leistungszeitraums aus Auftragsbestätigung oder Rechnung ist, dieser Zeitraum,
- bei einer Korrektur der ersetzte Lieferschein.

Lieferscheine buchen nichts.

An eine Rechnung an denselben Kunden hängst du sein PDF im Entwurf mit [Lieferschein anhängen](rechnungen-versenden.md#zusätzliche-anhänge).

## Rechnung aus Lieferscheinen

**Rechnung aus Lieferscheinen** unter **Verkauf › Lieferscheine** fasst mehrere Lieferscheine eines Kunden in einer Rechnung zusammen, etwa alle eines Monats, auch zu verschiedenen Auftragsbestätigungen oder ohne:

1. Wähle den **Kunden** und hake die Lieferscheine an, höchstens 50. An einem Lieferschein öffnet **Rechnung erstellen** denselben Dialog, mit ihm als Auswahl.
2. **Rechnungsentwurf anlegen** übernimmt Mengen und Texte aus den Lieferscheinen und Preis, Rabatt und Steuersatz aus der Auftragsbestätigung.

    Ohne Bestätigung kommen Preis, Steuersatz und Kundenrabatt aus dem Artikel mit derselben Nummer und Einheit. Passt keiner eindeutig oder lautet die Rechnung nicht auf Euro, stehen 0,00 € und, bei regulärer Umsatzsteuer, 19 % da; prüfe beides.
3. Prüfe den Entwurf und schreib ihn fest.

    Zahlungskonto und Ansprechpartner kommen aus dem Angebot, wenn sie für alle gewählten Lieferscheine gelten, sonst vom Kunden. Der Leistungszeitraum reicht vom ersten bis zum letzten Lieferdatum.

### Was auf der Rechnung steht und was zur Wahl steht

- **Unter jeder Position** steht auf der Rechnung ihr Lieferschein mit Nummer und Lieferdatum, im PDF und in der E-Rechnung (Beschreibung der Position, BT-154).
- **Referenzen:** [Lieferschein](rechnungen-angaben.md#referenznummern) nimmt nur eine Nummer auf und bleibt bei mehreren leer. Bestellung, Vertrag und die anderen stehen nur da, wenn sie für alle gelten.
- Für einen Lieferschein ohne Auftragsbestätigung gelten Bestellung und Vertrag [des Kunden](kontakte-rechnungen.md#bestellung-und-vertrag).
- **Zur Wahl** stehen festgeschriebene Lieferscheine an Kunden aus den Kontakten, die weder storniert noch ersetzt sind und noch auf keiner Rechnung stehen, auch auf keinem Entwurf. Einer aus einer Rechnung gehört schon zu ihr.

    Er fehlt auch, wenn die Menge schon über die Auftragsbestätigung berechnet oder das Angebot am Angebot abgerechnet ist (Rechnung aus dem Angebot, Abschlag oder Schlussrechnung).
- **Einmal abgerechnet** lässt sich ein Lieferschein weder noch einmal berechnen noch stornieren oder korrigieren.

    Er ist wieder frei, wenn du den Entwurf löschst, alle seine Positionen herausnimmst (passe dann auch Fußtext und Leistungszeitraum an) oder die Rechnung stornierst.
- Bei festem Gesamtrabatt, oder wenn ein Lieferschein eine Position mit festem Rabattbetrag nicht mit der ganzen Menge enthält, rechnest du nur [an der Bestätigung](auftragsbestaetigungen.md#rechnungen-zur-auftragsbestätigung) ab.
- Die Sammelrechnung ändert an den Lieferscheinen selbst nichts.

### Fehler nach dem Festschreiben

- **Lieferschein falsch, Rechnung schon festgeschrieben:** Storniere die Rechnung, korrigiere den Lieferschein und rechne den neuen ab. **Ersatzrechnung erstellen** geht dann nicht, weil der alte Lieferschein nicht mehr gilt.

    Es geht auch nicht, wenn du die Lieferung nach dem Storno schon über die Auftragsbestätigung neu berechnet hast. Einen offenen Rest rechnest du an der Auftragsbestätigung ab. Wann sich eine Rechnung zur Auftragsbestätigung nicht mehr ersetzen lässt, steht [dort](auftragsbestaetigungen.md#ersatzrechnung-zur-auftragsbestätigung).
- Nennt eine Rechnung an denselben Kunden die Nummer nur als Referenz „Lieferschein“, von Hand oder über die API, fehlt der Lieferschein in der Auswahl; stornieren und korrigieren lässt er sich weiter.

    Ob eine dort eingetragene Nummer stimmt oder schon abgerechnet ist, prüft Haben nicht.

### Getrennt abrechnen

Getrennt abrechnen musst du Lieferscheine

- deren Bestätigungen sich in Währung, Preisart, Umsatzsteuer, Art der Leistung an [Privatkunden in anderen EU-Ländern](rechnungen-eu-privatkunden.md), Sprache oder Gesamtrabatt unterscheiden;
- ohne Bestätigung neben einer mit Gesamtrabatt oder mit einer anderen Umsatzsteuer, als eine neue Rechnung an den Kunden [vorschlägt](rechnungen-umsatzsteuer.md#umsatzsteuer-vom-kunden);
- mit verschiedenen [Markenprofilen](beleggestaltung-marken.md#markenprofile);
- bei [Soll-Versteuerung](umsatzsteuer-kennzahlen.md#leistungstag-bei-soll-versteuerung) aus verschiedenen [Voranmeldungszeiträumen](umsatzsteuer-zeitraum.md#voranmeldungszeitraum), ohne Voranmeldung aus verschiedenen Jahren: Die Steuer entsteht mit Ablauf des Zeitraums, in dem du lieferst ([§ 13 Abs. 1 Nr. 1 Buchst. a UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html)). Als Kleinunternehmer entfällt das;
- aus einem Jahr als Kleinunternehmer und einem mit Regelbesteuerung.

Überschneiden sich zwei Bestätigungen als [Fassungen derselben Bestellung](auftragsbestaetigungen.md#rechnungen-zur-auftragsbestätigung), rechnest du nur eine davon ab.
