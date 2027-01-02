---
title: "Wiederkehrende Rechnungen automatisch erstellen"
description: >-
  Für Pauschalen, Wartung oder Hosting eine Vorlage anlegen: Intervall, Leistungszeitraum, Platzhalter, Anhänge und was am Termin von selbst passiert.
---

# Wiederkehrende Rechnungen

Für Pauschalen, Wartungsverträge oder Hosting legst du eine Vorlage an. Haben erzeugt daraus zu jedem Termin eine Rechnung.

> [!WARNING]
> Mit **Sofort festschreiben** oder **Festschreiben und per E-Mail senden** entsteht die Rechnung ohne deine Prüfung. Eine festgeschriebene Rechnung änderst du nur über [Storno oder Korrektur](rechnungen-korrigieren.md). Willst du vorher prüfen, wähle **Als Entwurf anlegen**.

## Vorlage anlegen

Der Editor ist aufgebaut wie der für Rechnungen.

1. Unter **Rechnungen › Wiederkehrend › Neue Vorlage** eine Vorlage anlegen.
2. Oben **Name der Vorlage** und Kunde eintragen, dann die Termine, darunter die Positionen mit Summen. Artikel wählst du aus dem [Katalog](rechnungen-artikel.md#artikelkatalog).
3. Zahlung, Steuer, Referenznummern, E-Rechnung, was am Termin passiert sowie Laufzeit und Kündigung stehen eingeklappt darunter.

## Termine und Zeitraum

| Feld | Bedeutung |
|---|---|
| Name der Vorlage | für die Liste, Pflicht |
| Intervall | wöchentlich, alle 2 oder 4 Wochen, monatlich, alle 2 Monate, vierteljährlich, halbjährlich, jährlich oder mit eigenem Abstand **alle … Monate** bzw. **alle … Jahre** |
| Nächste Rechnung am | Rechnungsdatum des nächsten Termins. Fehlt der Tag im Zielmonat, gilt das Monatsende. |
| Letzte Rechnung bis | optional. Danach entstehen keine Rechnungen mehr, und die Vorlage wird inaktiv. |
| Leistungszeitraum | [Laufend, ab Rechnungsdatum, folgend, vergangen, bis zum Vortag, bis zum Rechnungsmonat oder keiner](#leistungszeitraum) |
| Am Termin | [Entwurf, festschreiben oder senden](#was-am-termin-passiert) |

### Leistungszeitraum

- **Laufender Zeitraum:** ab dem Rechnungsmonat (Vorauszahlung).
- **Ab Rechnungsdatum:** auf den Tag genau bis zum Tag vor dem nächsten Termin, etwa für einen Vertrag, der mitten im Monat beginnt: Die jährliche Rechnung vom 22.11.2027 nennt 22.11.2027 bis 21.11.2028. Bei Wochen dasselbe wie **Laufender Zeitraum**.
- **Folgender Zeitraum:** ab dem Monat danach, bei Wochen ab dem nächsten Termin; er dauert ein Intervall (Vorauszahlung mit Vorlauf: Die monatliche Rechnung vom 17.12. nennt den Januar).
- **Vergangener Zeitraum:** die Monate davor (Abrechnung).
- **Bis zum Vortag:** auf den Tag genau vom vorigen Termin bis zum Tag vor der Rechnung, etwa für einen Vertrag ab Monatsmitte, den du im Nachhinein abrechnest: Die jährliche Rechnung vom 15.11.2027 nennt 15.11.2026 bis 14.11.2027. Bei Wochen dasselbe wie **Vergangener Zeitraum**.

    Auch die erste Rechnung nennt ein ganzes Intervall. Begann der Vertrag später, lass sie als Entwurf anlegen und ändere dort den Zeitraum, auch in Texten mit Platzhaltern. Endet der Vertrag, muss **Letzte Rechnung bis** den Termin danach einschließen, sonst fehlt die letzte Abrechnung. Hakst du die [Kündigung](fristen.md#vertragsfristen) mit Häkchen ab, trägt Haben ihn selbst ein.
- **Bis zum Rechnungsmonat** (bei Wochen **Bis zum Rechnungsdatum**): bis einschließlich Rechnungsmonat.
- **Kein Leistungszeitraum:** es gilt das Rechnungsdatum.

### Was am Termin passiert

- **Als Entwurf anlegen:** du prüfst und schreibst selbst fest.
- **Sofort festschreiben:** Nummer, PDF, E-Rechnung und Buchung.
- **Festschreiben und per E-Mail senden** schickt sie dazu an den Kunden ([Versand](rechnungen-versenden.md#per-e-mail-versenden)).

Ohne Häkchen bei **Vorlage aktiv** entstehen keine Rechnungen.

## Weitere Angaben

| Feld | Bedeutung |
|---|---|
| Kunde, [Ansprechpartner](kontakte-ansprechpartner.md#ansprechpartner), Kopftext, Positionen, Netto oder Brutto, Fußtext, Zahlungsziel, E-Rechnung, Umsatzsteuer, Aufbewahrungshinweis, § 35a EStG | wie im Rechnungseditor |
| Zahlungsart | Überweisung oder SEPA-Lastschrift ([Lastschrift](rechnungen-lastschrift.md#lastschrift)) |
| Referenznummern | [Nummern](rechnungen-angaben.md#referenznummern), die jede Rechnung der Vorlage trägt |
| Laufzeit und Kündigung | optional. Haben erinnert an den letzten Kündigungstag ([Vertragsfristen](fristen.md#vertragsfristen)). |
| Markenprofil | nur mit mehreren [Markenprofilen](beleggestaltung-marken.md#markenprofile), siehe unten |

- **Referenznummern:** Eine neue Vorlage beginnt mit Bestellung und Vertrag des Kunden; änderst du sie später am Kontakt, trag sie auch in der Vorlage ein.
- **Markenprofil:** **wie beim Kunden** (ab Werk, auch bei Vorlagen aus der [REST-API](api-weitere-rechnungen.md#wiederkehrende-rechnungen)) nimmt bei jedem Termin das Profil am Kontakt, sonst gilt das gewählte.

## Kostenstellen

Unter **Kostenstellen je Position** kannst du KOST1 und KOST2 für jede Position wählen. Hat das [Markenprofil](beleggestaltung-marken.md#umsatz-je-marke) welche, gelten sie, solange **Wie Markenprofil** gewählt ist.

Neue Rechnungen übernehmen die Zuordnung aus der Vorlage. Beim Festschreiben geht sie mit der jeweiligen Position ins Journal und in den DATEV-Export. Änderungen an der Vorlage gelten für künftige Rechnungen.

Ist eine zugeordnete Kostenstelle archiviert, zeigt die Vorlage den Fehler. Wähle eine verfügbare Kostenstelle oder entferne die Zuordnung. Der Termin bleibt fällig.

Bei eingeschalteten [Sphären](buchhaltung-sphaeren.md) braucht jede Position mit Erlös eine KOST1 mit Sphäre, aus der Vorlage oder vom Markenprofil, sonst lässt sich die Rechnung nicht festschreiben.

## Platzhalter für Monat und Zeitraum

In Kopftext, Überschriften, Textzeilen, Bezeichnung und Beschreibung der Positionen und Fußtext ersetzt Haben zusätzlich zu den [Platzhaltern für den Belegtext](rechnungen-platzhalter.md#platzhalter):

| Platzhalter | Beispiel |
|---|---|
| `{monat}` | November |
| `{jahr}` | 2026 |
| `{quartal}` | Q4 |
| `{zeitraum}` | November 2026, bei mehreren Monaten Oktober – Dezember 2026, bei Wochen und angebrochenen Monaten mit Tagen, etwa 23.11.2026 – 29.11.2026 |

Bezug ist der Leistungszeitraum, sonst das Rechnungsdatum: „Wartung {monat} {jahr}“ wird zu „Wartung November 2026“. Bei mehreren Monaten nennen `{monat}`, `{jahr}` und `{quartal}` den Beginn. **Nächste Rechnung** neben dem Formular, in schmaleren Fenstern und neben der angehefteten Vorschau darunter, zeigt sie mit ihrem Leistungszeitraum.

## Vorschau der nächsten Rechnung

**Vorschau** im Kopf der Vorlage zeigt das Blatt der nächsten Rechnung, wie es gerade im Formular steht, mit eingesetzten Platzhaltern und allem, was am Termin vom Kunden kommt: Sprache, Skonto, Zahlungskonto und Markenprofil.

Bedienen lässt sie sich wie die [Vorschau der Rechnung](rechnungen-entwurf.md#vorschau), nur ohne **Gestaltung**. Sie legt nichts an und verbraucht keine Nummer; statt der Nummer steht „ENTWURF“ (englisch „DRAFT“), denn die Nummer entsteht erst beim Festschreiben.

Fehlt bei Zahlungsart Lastschrift ein gültiges Mandat, nennt die Vorschau denselben Grund, aus dem am Termin keine Rechnung entstünde. Liegt der nächste Termin hinter **Letzte Rechnung bis**, sagt sie, dass keine mehr entsteht.

## Wann die Rechnungen entstehen

Fällige Rechnungen entstehen spätestens eine Stunde nach dem Termin; war Haben aus, holt es verpasste Termine mit ihrem Datum nach. **… fällige jetzt anlegen** in der Liste startet den Lauf sofort.

### Reihenfolge der Nummern

Der Lauf nimmt sich die Vorlagen nach **Nächste Rechnung am** vor, bei gleichem Datum nach dem Namen.

Mit **Sofort festschreiben** bekommen die Rechnungen in dieser Reihenfolge ihre Nummern; die nachgeholten Termine einer Vorlage sind alle dran, bevor die nächste Vorlage folgt.

Vor einer gemeinsamen Rechnung kommen erst die früheren Termine der weiteren Vorlagen. Eine [gemeinsame Rechnung](#vorlagen-mit-demselben-termin) ist mit der ersten ihrer Vorlagen dran.

### Wenn etwas scheitert

- **Festschreiben:** Scheitert es, etwa weil die IBAN oder die Angabe zu einem neuen [Pflichtfeld](rechnungen-artikel.md#pflichtfelder) fehlt, bleibt ein Entwurf.
- **Versand:** Scheitert nur der Versand, ist die Rechnung festgeschrieben und du schickst sie von Hand.

Die Vorlage zeigt den Fehler.

## Vorlage beenden

Eine Vorlage mit erzeugten Rechnungen kannst du deaktivieren, eine ohne löschen (**⋯ › Vorlage löschen**).

Vorlagen aus Lexware Office, sevDesk, FastBill und MOCO kommen pausiert an ([Lexware Office](lexoffice.md#serienvorlagen), [sevDesk](sevdesk-vorlagen.md#wiederkehrende-rechnungen), [FastBill](fastbill.md#wiederkehrende-rechnungen), [MOCO](moco.md#wiederkehrende-zusatzleistungen)).

## Vorlagen mit demselben Termin

Fallen aktive Vorlagen desselben Kunden auf denselben Tag, entsteht eine Rechnung mit den Positionen aller. Dafür muss Folgendes gleich sein:

- Zahlungsart, Zahlungsziel, E-Rechnung, Umsatzsteuer, Netto oder Brutto, [Referenznummern](rechnungen-angaben.md#referenznummern), Ansprechpartner und Markenprofil (**wie beim Kunden** und dasselbe fest gewählte Profil gelten als verschieden),
- der Monat, in dem der Leistungszeitraum endet, ohne Zeitraum der des Rechnungsdatums. Bei Soll-Versteuerung bestimmt er, in welche Voranmeldung die ganze Rechnung gehört ([Leistungstag](umsatzsteuer-kennzahlen.md#leistungstag-bei-soll-versteuerung)).

Eine Monatsvorlage (**Laufender Zeitraum**) passt zu einer Jahresvorlage, deren Zeitraum im selben Monat endet, etwa mit **Bis zum Rechnungsmonat**, aber nicht zu einer, die ein Jahr im Voraus abrechnet.

### Was die gemeinsame Rechnung enthält

- Sie nennt, wenn eine der Vorlagen einen Leistungszeitraum hat, die ganze Spanne und unter jeder Position den Zeitraum oder das Leistungsdatum ihrer Vorlage.
- Sie hat die Kopf- und Fußtexte aller Vorlagen, gleiche nur einmal, und alle Anhänge.
- Sie bleibt Entwurf, sobald eine Vorlage **Als Entwurf anlegen** hat, und geht nur per E-Mail raus, wenn alle sie versenden. Wird sie deshalb nach dem Festschreiben nicht versendet, steht der Hinweis an den Vorlagen, die versenden wollten.

Klappt die gemeinsame Rechnung nicht:

- **Fehler:** Scheitert das Anlegen der gemeinsamen Rechnung, etwa wegen einer archivierten Kostenstelle in einer der Vorlagen, entsteht für diesen Termin jede für sich. Die betroffene Vorlage zeigt den Fehler.
- **Zu groß:** Passen die Vorlagen nicht zusammen auf eine Rechnung (zu viele Positionen oder Anhänge, zu langer Text), bekommt eine Vorlage, die nicht mehr passt, eine eigene.

Sollen zwei Vorlagen getrennt bleiben, gib ihnen etwa verschiedene Termine.

**Nächste Rechnung** und **Vorschau** an der Vorlage zeigen nur deren eigene Positionen.

## Anhänge an der Vorlage

PDF-Dateien hängst du an die gespeicherte Vorlage, in zwei Abschnitten unter den Positionen:

- **Anhänge an jeder Rechnung:** bleiben an der Vorlage, etwa AGB oder eine Leistungsbeschreibung.
- **Anhänge an der nächsten Rechnung:** gelten nur für einen Zeitraum, etwa der Leistungsnachweis des Monats. Die nächste Rechnung nimmt sie mit, danach stehen sie nicht mehr an der Vorlage.

Holt Haben mehrere Termine nach, bekommt die nur einmaligen Anhänge der früheste. Löschst du diesen Entwurf, sind sie mit weg.

An der Rechnung sind es dann gewöhnliche [Anhänge](rechnungen-versenden.md#zusätzliche-anhänge). Versendet Haben sie am Termin, gehen alle mit. Sind sie dafür zu groß (Microsoft 365: [2,5 MB](einrichtung-email-microsoft.md#e-mail-über-microsoft-365)), scheitert der Versand; beim Versand von Hand kannst du Anhänge abwählen.

Erlaubt sind PDF-Dateien bis 20 MB, zusammen höchstens zehn je Vorlage. Entfernst du einen Anhang an der Vorlage, behalten ihn die schon erzeugten Rechnungen.
