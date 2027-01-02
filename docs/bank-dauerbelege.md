---
title: "Dauerbelege und Abos im Bankabgleich"
description: >-
  Dauerbeleg buchen und zuordnen, anders abgebuchte Beträge prüfen und aus regelmäßigen Abbuchungen neue Dauerbelege
  anlegen.
---

# Dauerbelege: noch zu prüfen

Belege aus einem [Dauerbeleg](belege-dauerbelege.md) (Miete, Versicherung, Leasing) entstehen ungebucht mit dem Status „Zu prüfen“. Passt ihr Betrag genau zu einem Ausgang, zeigt Haben sie als Vorschlag **Dauerbeleg**:

- **Buchen und zuordnen** bucht den Beleg wie **Buchen** auf der Belegseite und ordnet ihm in einem Schritt den Umsatz zu.

    Fehlt dem Beleg etwas, steht der Grund im Feld, und nichts ist gebucht. Bei § 13b oder innergemeinschaftlichem Erwerb steht dort **Beleg prüfen**; dann buchst du auf der Belegseite.
- Die Belegnummer öffnet den Beleg; nach dem Buchen erscheint er hier als gewöhnlicher Vorschlag.

Haben bucht einen Dauerbeleg nie von selbst, auch nicht bei einem eindeutigen Treffer.

## Anders abgebucht als im Dauerbeleg

Werden statt 49,00 € auf einmal 59,00 € abgebucht, steht am Umsatz „Dauerbeleg Software: 59,00 € statt 49,00 €“, solange der Umsatz noch ganz offen ist. Auf der [Übersicht](einrichtung-oberflaeche.md#die-übersicht) steht dafür eine Aufgabe unter **Zu erledigen**, außer der Umsatz ist als [privat gekennzeichnet](bank-privatkonto.md#privates-konto-umsätze-ohne-buchungsart) oder sein Konto ist [ausgeschlossen](bank-konto-entfernen.md#fremdes-konto-ausschließen).

- **Beleg prüfen** öffnet den angelegten Beleg. Trägst du dort den neuen Betrag ein und speicherst, schlägt Haben ihn zum Buchen und Zuordnen vor; bei § 13b oder innergemeinschaftlichem Erwerb buchst du auf der Belegseite.
- **Ab jetzt 59,00 €** öffnet den Dauerbeleg mit dem neuen Betrag im Formular.

    - Er gilt erst, wenn du speicherst, und nur für künftige Belege.
    - Bei mehreren Positionen trägst du die neuen Beträge selbst ein.
    - Der Knopf fehlt, wenn der Dauerbeleg beendet ist oder den Betrag schon trägt und wenn der Beleg auf § 13b oder innergemeinschaftlichen Erwerb umgestellt ist.

Haben ändert, bucht und ordnet dabei nichts von selbst zu. Zum neuen Preis gehört in der Regel eine neue Rechnung.

Der Hinweis erscheint nur, wenn alles davon zutrifft:

- Der Ausgang geht an die IBAN, die am [Kontakt](kontakte-bankdaten.md#bankverbindungen) des Lieferanten steht.
- Der Betrag weicht um höchstens die Hälfte vom Betrag des Belegs ab, bei 49,00 € also von 24,50 € bis 73,50 €.
- Zwischen Buchungstag und Datum des Belegs liegen höchstens zehn Tage.
- Der Beleg ist in Euro, noch nicht gebucht und wird über das Geschäftskonto bezahlt.
- Kein anderer ungebuchter Beleg aus einem Dauerbeleg dieses Lieferanten passt genau zum Betrag. Belege, deren Datum mehr als zehn Tage nach der Buchung liegt, zählen dabei nicht.
- Der Umsatz steht nicht unter Verdacht, doppelt importiert zu sein.

Passen mehrere Dauerbelege desselben Lieferanten, nennt Haben alle, bis einer angepasst ist, und wählt keinen aus. Ist der Dauerbeleg angepasst, verschwindet die Aufgabe, und am Umsatz bleibt der alte Beleg zu prüfen.

## Regelmäßige Abbuchung: Dauerbeleg vorschlagen

Bucht dieselbe Gegenpartei im gleichen Abstand denselben Betrag ab, etwa ein Abo oder eine Versicherung, steht am Umsatz **Regelmäßige Abbuchung** mit dem Intervall und dem Tag, um den die nächste zu erwarten ist. Alle Vorschläge zusammen stehen unter [Auswertungen › Verträge](auswertungen-vertraege.md#verträge).

- **Als Dauerbeleg anlegen** öffnet das Formular ausgefüllt mit Lieferant, Betrag, Intervall, nächstem Termin und der Kategorie des letzten zugeordneten Belegs, ohne Beleg der letzten Buchung auf eine Kategorie. Umsatzsteuer übernimmt es nur von einem Beleg über genau diesen Betrag.

    Du lädst den Vertrag oder die Dauerrechnung hoch, prüfst die Angaben und speicherst; vorher legt Haben nichts an und bucht nichts.

    Der Dauerbeleg beginnt mit der nächsten Abbuchung. Fehlen Belege zu früheren, setz **Erster Beleg am** auf die erste davon.
- **Nicht mehr vorschlagen** gilt für die Gegenpartei, auch bei anderem Betrag, und lässt sich nicht zurücknehmen. Der Hinweis an ihren [Rechnungen](belege-dauerbelege.md#aus-einer-rechnung) entfällt mit, wenn die IBAN am Kontakt der Rechnung steht, ohne IBAN bei gleichem Namen. Einen [Dauerbeleg](belege-dauerbelege.md) kannst du trotzdem selbst anlegen.

Als regelmäßig gelten Abgänge in Euro mit derselben IBAN, ohne IBAN mit demselben Namen: monatlich oder vierteljährlich ab drei Abbuchungen, jährlich ab zwei.

Der Tag darf um bis zu vier Tage schwanken, etwa am Monatsende oder über ein Wochenende. Abbuchungen alle vier Wochen schlägt Haben nicht vor, weil ein Dauerbeleg diesen Abstand nicht kennt.

Keinen Vorschlag gibt es, wenn

- schon ein Dauerbeleg über diesen Betrag besteht, für denselben Lieferanten oder im gleichen Abstand zum gleichen Tag, auch ein pausierter oder beendeter,
- die nächste Abbuchung ausgeblieben ist, der Vertrag also vermutlich beendet ist,
- eine der Abbuchungen anders als auf einen Beleg oder eine Kategorie gebucht ist, etwa als Geldtransit, Steuer, Darlehen oder privat, oder Haben genau das vorschlägt,
- das Geld ans Finanzamt geht oder Gewerbesteuer ist,
- ein zugeordneter Beleg nach [§ 13b oder als innergemeinschaftlicher Erwerb](belege-ausland.md) gebucht ist: Diese Steuer trägt ein Dauerbeleg nicht,
- dieselbe Gegenpartei den Betrag zuletzt mehrmals im selben Monat abgebucht hat,
- das Konto privat oder ausgeschlossen ist.
