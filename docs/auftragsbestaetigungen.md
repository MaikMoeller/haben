---
title: "Auftragsbestätigungen schreiben und abrechnen"
description: >-
  Auftragsbestätigungen direkt oder aus einem Angebot anlegen, per E-Mail senden, in Teilmengen bestätigen und daraus Rechnungen erstellen.
---

# Auftragsbestätigungen

Mit einer Auftragsbestätigung hältst du fest, was dein Kunde bestellt hat. [Lieferscheine](lieferscheine.md) haben eine eigene Seite.

## Anlegen

Eine **festgeschriebene Auftragsbestätigung** hat eine eigene Nummer, ab Werk `AB-2026-001` ([Nummernformat](einrichtung-nummern.md#nummernformat)), und ein gespeichertes PDF, das ihre Seite zeigt.

Sie bucht nichts und erzeugt keine Rechnung. Eine festgeschriebene Auftragsbestätigung lässt sich weder ändern noch löschen, aber [stornieren](#stornieren).

Du legst sie an:

- **direkt** unter **Verkauf › Auftragsbestätigungen**, mit Kunde, Belegdatum und Positionen wie im Rechnungseditor:
    - Wähle Artikel aus dem Katalog oder gib sie von Hand ein; [Rabatte je Kunde](rechnungen-artikel.md#rabatte-je-kunde) gelten auch hier.
    - Bringt ein Artikel Kosten für [§ 35a EStG](rechnungen-steuerhinweise.md#arbeits--maschinen--und-fahrtkosten--35a-estg) mit, erscheint die Auswahl an jeder Position.
- **aus einem angenommenen Angebot** mit **Bestätigung festschreiben** unter **Antwort des Kunden**:
    - Übernommen werden die Auswahl des Kunden, Preise, Rabatte und Lieferanschrift, auf Wunsch der Zahlungsplan.
    - Das Belegdatum liegt frühestens am Tag der Annahme.
    - Zu einem Angebot kann es mehrere geben, auch über [einzelne Positionen und Teilmengen](#positionen-und-teilmengen-bestätigen).
- über die [REST-API](api-angebote.md#auftragsbestätigungen).

Unter **Referenznummern** trägst du die Nummern des Kunden ein. Wohin Rahmenvertrag, Abruf und Kommission gehören, steht unter [Referenznummern](rechnungen-angaben.md#referenznummern).

- Aus dem Angebot sind alle vorbelegt, ohne Angebot Bestellung und Vertrag mit der [Vorgabe am Kunden](kontakte-rechnungen.md#bestellung-und-vertrag). Ändern kannst du sie an jeder Bestätigung bis zum Festschreiben. Leerst du ohne Angebot eine Vorgabe, fehlt sie nur auf der Bestätigung; der Rechnungsentwurf nimmt sie wieder vom Kunden.
- Sie stehen auf dem PDF der Bestätigung und ihrer Lieferscheine, im Entwurf der Rechnung und auf der Seite der Bestätigung unter **Angaben**. Die Art „Lieferschein“ steht nur auf der Bestätigung. Die Suche über der Liste findet die Bestätigung über jede Nummer.

Außerdem gibt es bei einem angenommenen Angebot die **Auftragsbestätigung (PDF)** auf Abruf, mit den Positionen nach der Auswahl des Kunden, datiert auf den Tag der Annahme.

Sie entsteht bei jedem Abruf neu, bucht nichts und nimmt Firma und Kunde aus dem aktuellen Stand ([Pflichtangaben](rechnungen-festschreiben.md#pflichtangaben-einer-gmbh-oder-ug)).

Die Liste filterst du nach Text, **Zeitraum** (Belegdatum) und [Lieferstand](lieferscheine.md#geliefert-und-lieferstand): **Zu liefern** zeigt alles, wozu noch Lieferscheine fehlen, auch teilgelieferte und Aufträge ohne Lieferung.

**Zu berechnen** zeigt Aufträge, von denen Geliefertes noch auf keiner Rechnung und keinem Entwurf steht. Wird das Angebot schon am Angebot oder über eine andere Bestätigung abgerechnet, fehlen sie. Sind [Lieferscheine ausgeblendet](einrichtung-fragen.md#bereiche-ausblenden), zählt die bestätigte Menge.

In der Liste haben Auftragsbestätigungen **PDF herunterladen**, **Drucken** und, wo der Browser es kann, [**Teilen**](rechnungen-liste.md#teilen).

## Per E-Mail senden

**Auftragsbestätigung senden** schickt das PDF über deinen [E-Mail-Zugang](einrichtung-email.md), mit Betreff und Text aus der [Vorlage](rechnungen-versenden.md#vorlagen) **Auftragsbestätigung**. Empfänger ist wie beim Angebot der Ansprechpartner am Beleg, sonst die [Adresse des Kontakts](kontakte-felder.md#e-mail). Planen lässt sich der Versand nicht.

- Die **festgeschriebene** sendest du auf ihrer Seite unter **Per E-Mail**. Dort steht auch jeder Versand; ✉ in der Liste markiert versendete.
- Die **auf Abruf** sendest du am angenommenen Angebot unter **Per E-Mail**, solange es dazu keine festgeschriebene gibt. Der Versand steht beim Angebot.

> [!NOTE]
> Haben speichert das PDF auf Abruf nicht. Eine versendete Auftragsbestätigung ist ein Handels- oder Geschäftsbrief und sechs Jahre aufzubewahren (§ 147 Abs. 1 Nr. 3 AO, § 257 Abs. 1 Nr. 3 HGB): Schreib sie vor dem Senden fest, oder wähle **Blindkopie an mich** und hebe die Kopie auf.

Kam die E-Mail nicht an, kann Haben das [an der Bestätigung melden](rechnungen-versenden.md#nicht-zugestellt), auf Abruf am Angebot.

## Positionen und Teilmengen bestätigen

Bestellt der Kunde in mehreren Schritten, etwa erst 5 und später 15 von 20 Lizenzen, legst du je Bestellung eine Bestätigung an. Im Formular steht je angenommener Position die angebotene Menge, die schon bestätigte und **Diese Bestätigung**:

- Vorgeschlagen ist, was noch nicht bestätigt ist. Ist alles bestätigt, stehen dort wieder die Mengen des Angebots, für eine neue Fassung.
- Mit Menge 0 kommt eine Position nicht auf die Bestätigung. Ihre Überschrift geht auf die nächste Position desselben Abschnitts über, ihre Zwischensumme auf die vorige seit der letzten Zwischensumme, auch über eine Überschrift hinweg. Gibt es dort keine, entfallen sie.

    Mit [gegliederter Nummerierung](rechnungen-gliederung.md#nummerierung) bleiben beide in ihrem Abschnitt, der mit seiner Zwischensumme endet. Kommt keine seiner Positionen auf die Bestätigung, entfallen sie. Folgen danach Positionen ohne Überschrift, steht vor ihnen eine Zwischensumme, wenn sie sonst in den Abschnitt davor rutschten oder ihre eigene Zwischensumme zu viel zählte.
- Der Einzelpreis bleibt, der Betrag folgt der Menge; ein prozentualer Rabatt auch.
- Mehr als angeboten geht, mit einem Hinweis.
- Eine Position mit festem Rabattbetrag lässt sich nur mit der ganzen Menge bestätigen, ein Angebot mit festem Gesamtrabatt nur mit allen Positionen und Mengen.
- Die [Referenznummern](#anlegen) änderst du je Bestätigung, etwa die Nummer des Abrufs.

Lieferschein und Rechnung zur Bestätigung rechnen mit ihren Mengen.

Ersetzt eine neue eine frühere, etwa 8 statt 5 Lizenzen, rechne nur die neue ab: Haben erkennt das nicht, solange beide zusammen im Angebot bleiben.

## Stornieren

Bestellt der Kunde ab oder kommt der Rest nicht mehr, wählst du auf der Seite der Bestätigung **Stornieren**, nach einer Teillieferung **Rest stornieren**, auf Wunsch mit einem Grund. Storniert ist dann alles, was noch nicht geliefert ist. In der Liste und im Seitenkopf steht **Storniert** oder **Rest storniert**. Zurücknehmen lässt sich das nicht.

- Beleg und PDF bleiben unverändert, und der Kunde bekommt von Haben keine Nachricht.
- Neue Lieferscheine gibt es nicht mehr. Bestehende gelten weiter und lassen sich korrigieren und stornieren.
- Einen Lieferscheinentwurf zur Bestätigung schreibst du vorher fest oder löschst ihn.
- Eine neue Rechnung übernimmt nur noch, was geliefert und noch auf keiner Rechnung ist; trägst du im Entwurf mehr ein, weist Haben darauf hin. Bestehende Rechnungen bleiben, auch ihre Ersatzrechnung geht weiter; steht darauf mehr als geliefert, weist die Bestätigung darauf hin.
- Das Angebot bleibt angenommen. Die stornierte Menge gilt dort als nicht bestätigt, du kannst sie neu bestätigen, soweit sie nicht schon berechnet ist. Bei festem Rabattbetrag geht das nur mit der [ganzen Menge](#positionen-und-teilmengen-bestätigen).

> [!IMPORTANT]
> Schreibe vor dem Storno die Rechnung, wenn du ohne Lieferschein geleistet hast: Danach zählt nur, was auf Lieferscheinen steht.

## Rechnungen zur Auftragsbestätigung

Unter **Rechnungen** an der festgeschriebenen Auftragsbestätigung legt **Rechnung erstellen** einen Rechnungsentwurf über alles an, was noch auf keiner Rechnung steht; **Nur Geliefertes berechnen** im Menü daneben nimmt je Position nur, was festgeschriebene Lieferscheine geliefert haben.

Eine Integration legt solche Entwürfe über die [REST-API](api-angebote.md#rechnung-zur-auftragsbestätigung) an.

- Der Entwurf übernimmt aus der Bestätigung:
    - Kunde, Positionen mit Einzelpreis, Rabatt und Steuersatz und den Gesamtrabatt,
    - Umsatzsteuer, Leistungszeitraum, Lieferanschrift und Währung (in Fremdwährung ohne Skonto),
    - die [Referenznummern](rechnungen-angaben.md#referenznummern) ohne Lieferschein, auch die aus ihrem Angebot.
- Als Auftrag steht die der Bestätigung da, ohne eine solche ihre Nummer.
- Dazu kommt der Hinweis „Gemäß unserer Auftragsbestätigung AB-2026-001 vom …“, darunter der Fußtext aus dem [Standard für Rechnungen](rechnungen-texte.md#standard-je-belegart), wenn es einen gibt.
- [Zahlungsziel](rechnungen-zahlung.md#zahlungsziel-vom-kunden) und Skonto kommen vom Kunden, sonst aus den Firmendaten.

    Bei einer Bestätigung ohne Angebot kommen auch fehlende Bestellung und Vertrag vom Kunden.
- Mit Überschrift und Zwischensumme einer Position, die nicht auf den Entwurf kommt, verfährt Haben wie bei [Teilmengen](#positionen-und-teilmengen-bestätigen). Die Mengen änderst du im Entwurf.
- Bei **Nur Geliefertes berechnen** und nach dem [Storno der Bestätigung](#stornieren) ist der Leistungszeitraum das erste bis letzte Lieferdatum der Lieferungen, die noch auf keiner Rechnung stehen.

    Bei [Soll-Versteuerung](umsatzsteuer-kennzahlen.md#leistungstag-bei-soll-versteuerung) zählt die ganze Rechnung im Monat des letzten Tags: Reichen die Lieferungen über mehrere Monate, kürze im Entwurf Mengen und Zeitraum auf einen Monat und wähle die Funktion für den Rest noch einmal.
- Prüfe den Zeitraum im Entwurf, wenn eine andere Rechnung storniert oder über eine Menge korrigiert ist oder vor ihrem Lieferschein entstand: Welche Lieferung zu welcher Rechnung gehört, schließt Haben aus Datum, Menge und Reihenfolge.
- Als **berechnet** zählt je Position, was auf Rechnungen zur Bestätigung oder [aus ihren Lieferscheinen](lieferscheine.md#rechnung-aus-lieferscheinen) steht, auch auf Entwürfen; stornierte zählen nicht, ihre Ersatzrechnung wieder. Mehr als bestätigt geht, mit einem Hinweis an der Bestätigung und im Entwurf unter der Position.

### Ersatzrechnung zur Auftragsbestätigung

- Nach dem Storno einer Rechnung zur Bestätigung rechnest du ihre Leistung entweder hier neu ab oder mit **Ersatzrechnung erstellen**.

    Ist sie über die Bestätigung schon neu berechnet, auch nur zum Teil oder im Entwurf, lehnt Haben den Ersatz ab und nennt die Rechnung.

    Neben einer Rechnung aus einem Lieferschein geht der Ersatz nur, wenn dieselbe Lieferung damit nicht doppelt berechnet ist.
- Als Neuberechnung gilt jede Rechnung zur Bestätigung, die du nach dem Storno über dieselbe Position anlegst.

    Willst du nur den Rest berechnen, schreibe deshalb zuerst die Ersatzrechnung fest.

    Ausgenommen ist eine Rechnung über einen anderen Leistungszeitraum, etwa den nächsten Monat: Beide Rechnungen nennen ihren, sie überschneiden sich nicht, und für den neuen gab es nie einen Lieferschein, auch keinen inzwischen ersetzten oder stornierten.
- Steht nach dem Storno eine neue Rechnung oder ein älterer Entwurf zur Bestätigung da, auch erst danach festgeschrieben, darf mit dem Ersatz zusammen höchstens die bestätigte Menge berechnet sein, oder die gelieferte, wenn sie höher ist.

### Korrektur, Rabatt und Angebot

- Eine festgeschriebene [Rechnungskorrektur](rechnungen-korrigieren.md#storno-und-rechnungskorrektur) mindert das Berechnete um die Menge ihrer übernommenen Position, wenn diese je Einheit denselben Betrag nach Positions- und Gesamtrabatt zurücknimmt, den die Rechnung berechnet hat.

    Jeder andere Betrag ist eine Preiskorrektur und nimmt keine Menge zurück. Nimmst du eine Position zurück und legst sie in derselben Korrektur mit gleicher Bezeichnung und Einheit neu an, zählt nur die nicht neu berechnete Menge als zurückgenommen.

    Korrigierst du eine Teilmenge, passe auch einen festen Rabattbetrag an. Korrekturen, die mit einer älteren Version von Haben angelegt wurden, zählen nicht.
- Einen festen Rabattbetrag teilt Haben auf mehrere Rechnungen auf: an der Position nach der Menge, beim Gesamtrabatt nach dem Betrag der Positionen. Ist alles berechnet, ergeben die Teile zusammen den vereinbarten Betrag, bis auf einen Rundungscent, wenn eine Rechnung dazwischen storniert oder gelöscht ist. Mit einem festen Gesamtrabatt und Positionen mit negativem Betrag geht nur alles auf einer Rechnung. Änderst du im Entwurf die Menge, passe den Rabatt mit an.
- Ist das Angebot der Bestätigung schon am Angebot abgerechnet (Rechnung aus dem Angebot, Abschlag oder Schlussrechnung), fehlt der Knopf, und die Karte nennt den Grund.

    Umgekehrt fehlen am Angebot die Knöpfe zur Rechnung, sobald es eine Rechnung zur Bestätigung oder aus ihren Lieferscheinen gibt.

    Beim Festschreiben prüft Haben das noch einmal, auch für eine Ersatzrechnung nach Storno und einen Abschlag von Hand: Ist das Angebot auf dem anderen Weg schon festgeschrieben abgerechnet, lässt sich die Rechnung nicht festschreiben.
- Mehrere Bestätigungen zu einem Angebot rechnest du einzeln ab, solange die schon abgerechneten, auch als Entwurf, zusammen mit der nächsten an keiner Position mehr umfassen als das Angebot, wie bei [Teilaufträgen](#positionen-und-teilmengen-bestätigen).

    Je Position zählt die bestätigte Menge, die berechnete, wenn sie höher ist; eine Alternative zählt wie ihre Hauptposition.

    Was darüber hinausginge, gilt als neue Fassung derselben Bestellung:

    - An den überschneidenden Bestätigungen fehlt der Knopf, und die Karte nennt die Bestätigung, an der du weiter abrechnest.
    - Nach dem Storno ihrer Rechnungen geht es über eine andere.
    - Eine ältere Bestätigung, die sich wegen gleichlautender Positionen nicht eindeutig zuordnen lässt, gilt als überschneidend.
