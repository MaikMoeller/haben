---
title: "Dauerbelege für Miete, Versicherung und Abos"
description: >-
  Regelmäßige Ausgaben mit festem Betrag: Vorlage mit Vertrag anlegen, Belege zu den Terminen erzeugen, Vorsteuer,
  Pausieren und Beenden.
---

# Dauerbelege

Für Ausgaben, die in festen Abständen mit gleichem Betrag anfallen, etwa Büromiete, Versicherung, Leasing oder Abos, legst du unter **Dauerbelege** (Menü **Ausgaben**) einmal eine Vorlage mit dem Vertrag an. Haben legt daraus zu jedem Termin einen Beleg an und schlägt ihn im [Bankabgleich](bank-dauerbelege.md) vor; gebucht wird nichts von selbst.

## Anlegen

1. **Neuer Dauerbeleg** öffnen.
2. Unter **Vorlagedaten** eintragen:
    - **Bezeichnung**, **Lieferant** (aus den Kontakten oder frei) und **Bezahlung**,
    - unter **Umsatzsteuer im Dokument**, was das Dokument zur Steuer sagt ([unten](#vorsteuer-nur-mit-steuerausweis-oder-als-kleinbetragsrechnung)),
    - den **Vertrag oder die Dauerrechnung** (wie einen Beleg, bis 20 MB),
    - optional die **Vertrags- oder Kundennummer**.
3. Unter **Termine** wählen: **Erster Beleg am**, **Intervall** (wöchentlich, alle 2 oder 4 Wochen, monatlich, alle 2 Monate, vierteljährlich, halbjährlich, jährlich) und **Ankertag**.
    - Optional: **Vertragsbeginn (gilt ab)** und **Endet nach dem**.
    - **Fällig Tage nach dem Termin** steht auf 0 (fällig am Termin).
4. Unter **Positionen** je Position **Kategorie**, **Steuersatz**, Betrag und optional eine **Beschreibung** (bis 200 Zeichen) eintragen. Darunter stehen eingeklappt **Laufzeit und Kündigung** ([Vertragsfristen](fristen.md#vertragsfristen)), **USt-IdNr. des Lieferanten** und **Notiz**.
5. Sind [Kostenstellen](buchhaltung-kostenstellen.md) eingerichtet, kannst du unter **Kostenstellen je Position** einer Aufwandsposition KOST1, KOST2 oder beide zuordnen. Neue Belege übernehmen diese Zuordnung.
6. **Dauerbeleg anlegen**.

Erkennt Haben im Bankabgleich eine [regelmäßige Abbuchung](bank-dauerbelege.md#regelmäßige-abbuchung-dauerbeleg-vorschlagen) ohne Dauerbeleg, öffnest du dort dasselbe Formular schon ausgefüllt.

### Aus einer Rechnung

An einer Rechnung öffnet **⋯ › Als Dauerbeleg anlegen** das Formular mit ihren Angaben, etwa an der Jahresrechnung einer Versicherung. Es geht an offenen und gebuchten Rechnungen.

- **Vorbelegt:** Lieferant, Positionen, Bezahlung und die Vertragsnummer, wenn die Rechnung genau eine nennt. Ein Privatanteil steht als Position **Privatentnahme** oder als Fläche dabei. Der Vertrag ist die Datei der Rechnung.
- **Termine:** Intervall und **Erster Beleg am** folgen aus dem [Leistungszeitraum](belege-pruefen.md). Ohne Zeitraum über einen ganzen Monat, ein Quartal, ein halbes oder ein ganzes Jahr wählst du das Intervall selbst.
- **Betrag ohne Umsatzsteuer:** Hat die Rechnung einen anderen Satz als 19, 7 oder 0 %, einen Abzug oder eine Fremdwährung, steht der Bruttobetrag in Euro da. Enthielt sie Umsatzsteuer, sagt ein Hinweis, dass sie fehlt. Auch ein Privatanteil fehlt dann: Die Kategorie ist offen, den Anteil trägst du an den Belegen ein, die daraus entstehen.
- **Vorsteuer zu den späteren Terminen:** Du ziehst sie nur ab, wenn das Dokument auch für sie als Rechnung gilt ([unten](#vorsteuer-nur-mit-steuerausweis-oder-als-kleinbetragsrechnung)). Schickt der Lieferant jedes Mal eine neue Rechnung, wähle **Nicht ausgewiesen** und trag den Bruttobetrag ein; die Vorsteuer kommt mit der neuen Rechnung.
- **Die Rechnung bleibt, wie sie ist:** Eine offene buchst du selbst. Löschen lässt sie sich erst, wenn der Dauerbeleg gelöscht ist oder eine andere Datei hat.
- **Hinweis:** Umfasst der Leistungszeitraum ein Jahr und gibt es zum Lieferanten keinen Dauerbeleg, fragt Haben über der Rechnung **Wiederkehrende Rechnung?**, bis auch das Jahr danach vorbei ist. **Nicht mehr vorschlagen** gilt für alle Rechnungen des Lieferanten und lässt sich nicht zurücknehmen.

Schickt der Lieferant zum nächsten Termin eine neue Rechnung, gibt es zwei Belege. [Lösche](belege-stornieren.md#löschen) den ungebuchten Beleg aus dem Dauerbeleg und buche die Rechnung.

Der Eintrag fehlt an stornierten Rechnungen, Gutschriften, deinen eigenen Ausgangsrechnungen, Abrechnungen über Vorauszahlungen und Rechnungen nach [§ 13b oder als innergemeinschaftlicher Erwerb](belege-ausland.md), ebenso, wenn schon ein Dauerbeleg mit derselben Datei besteht.

## Felder der Vorlage

| Feld | Bedeutung |
| --- | --- |
| Erster Beleg am, später Nächster Beleg am | Belegdatum des nächsten Belegs, etwa der Zahlungsbeginn laut Vertrag. |
| Ankertag | Tag im Monat der Folgetermine (1–31), etwa 18, wenn der erste Beleg am 20. liegt. |
| Vertragsbeginn (gilt ab) | Optional; hält den Vertragszeitraum fest und steuert den Lauf nicht. |
| Endet nach dem | Optional. Der letzte Beleg entsteht am letzten Termin bis zu diesem Tag, danach ist der Dauerbeleg beendet. |
| Fällig Tage nach dem Termin | Ganze Tage von 0 bis 120; 0 heißt fällig am Termin. |
| Vertrags- oder Kundennummer | Steht als Rechnungsnummer an jedem Beleg. |
| Bezahlung | wie am Beleg (siehe [Bezahlung](belege-bezahlen.md#bezahlung)). |

- **Folgetermine:** Sie liegen wie bei [wiederkehrenden Rechnungen](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen).
- **Ankertag:** Beim Anlegen mit dem Tag des ersten Termins vorbelegt und änderbar; der erste Beleg bleibt an seinem Datum. Bei wöchentlichem Intervall (auch alle 2 oder 4 Wochen) ohne Wirkung und ausgeblendet.
- **Vertragsbeginn:** mit dem ersten Termin vorbelegt, [aus einer Rechnung](#aus-einer-rechnung) leer. Ein Termin davor entsteht trotzdem.
- **Anzeige:** Liste und Detail zeigen „gilt ab …“, mit Ende „… bis …“, ohne Vertragsbeginn nur „bis …“, ohne beide Grenzen nichts.
- **Leeres Feld** bei **Fällig Tage nach dem Termin** verhindert das Speichern.
- **Vertragsnummer:** Sie steht auch im Verwendungszweck einer [SEPA-Überweisung](belege-ueberweisen.md#überweisen-sepa-datei) und des [GiroCodes](belege-ueberweisen.md#überweisen-per-girocode) und hilft dem Bankabgleich. Mit [Platzhaltern](#platzhalter) steht der Zeitraum des Termins darin.

## Kategorien, Steuersätze, Beschreibung

Jede Position hat ihre eigene **Kategorie**, die Vorlage selbst hat keine. Wie [am Beleg](belege-kategorien.md) stehen deine [eigenen Konten](buchhaltung-eigene-konten.md) in der Auswahl direkt unter ihrer Kategorie, etwa „Telefon: Mobilfunk (4926)“ unter „Telefon (4920)“; die Belege zu den Terminen übernehmen das Konto.

Jeder Steuersatz ist je Kategorie und je eigenem Konto einmal möglich: „Telefon“ und „Telefon: Mobilfunk“ dürfen beide 19 % tragen. Ein Privatanteil gehört zu seiner Position, so haben etwa Miete und Arbeitszimmer je einen nach Fläche zum selben Satz.

**Position hinzufügen** übernimmt Kategorie und eigenes Konto der letzten Position mit einem Satz, den es dort noch nicht gibt. Ist dort jeder Satz vergeben, wählst du die Kategorie an der neuen Position.

Eine **Beschreibung** ist optional und steht am Termin-Beleg an der Position. Wie die [Jahresaufstellung für den Steuerberater](pauschalen-aufstellung.md#jahresaufstellung-für-den-steuerberater) sie verwendet, steht dort.

Die Beschreibung gilt für künftig erzeugte Termin-Belege. Schon erzeugte tragen eine nachträglich eingetragene Beschreibung nicht an der Position, sie stehen unter dem Namen des Dauerbelegs, bis du sie im [Beleg](belege-betraege.md) änderst.

Mit [**⋯ › Privatanteil nach Fläche**](belege-privatanteil.md#nach-fläche) legst du unter der Position eine Entnahme an oder ersetzt ihren bisherigen Privatanteil. Die folgenden Belege tragen sie, schon erzeugte bleiben, wie sie sind. Unter **Brutto** steht in der Liste der ganze Betrag je Termin, betrieblicher Teil und Entnahme zusammen.

### Platzhalter

In **Vertrags- oder Kundennummer**, **Beschreibung der Positionen** und **Notiz an jedem Beleg** ersetzt Haben beim Anlegen jedes Belegs die Platzhalter `{monat}`, `{jahr}`, `{quartal}` und `{zeitraum}` aus den [wiederkehrenden Rechnungen](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen).

- Bezug ist der Termin des Belegs: „Prämie {quartal} {jahr}“ wird beim Termin am 10.12.2026 zu „Prämie Q4 2026“, `{zeitraum}` zu „Dezember 2026“, auch bei wöchentlichen Terminen der Monat, nicht die Woche.
- Einsetzen wie in den [Belegtexten](rechnungen-platzhalter.md#platzhalter), mit **{ } Platzhalter** oder `{`. Das Menü zeigt den Wert zum nächsten Termin.
- Die Vorlage behält die Platzhalter; unter **Nächster Beleg** zeigt das Formular Termin, Betrag, Rechnungsnummer und deine Notiz zum nächsten Termin.
- Deckt eine Zahlung einen anderen Zeitraum ab als den des Termins, etwa ein Abo für den Folgemonat, schreib ihn ohne Platzhalter.
- Der Bankabgleich findet die Rechnungsnummer im Verwendungszweck nur ganz, samt Zeitraum. Nennt eine Lastschrift nur die Vertragsnummer, schreib den Zeitraum in die Notiz statt in die Nummer.

## Was zu jedem Termin entsteht

Haben prüft stündlich, ob ein Termin fällig ist. Verpasste Termine, etwa weil Haben aus war, holt der Lauf mit ihrem Datum nach.

- **Von Hand:** Der Knopf **… fällige Belege jetzt anlegen** in der Liste nennt die Zahl der Belege, die er anlegt, nicht die der Vorlagen.
- **Rückfrage:** Der Knopf öffnet eine Rückfrage mit der Zahl der Belege, den betroffenen Vorlagen sowie dem ersten und letzten Termin. Erst ihre Aktion startet den Lauf; **Abbrechen** legt nichts an.

Zu jedem Termin entsteht:

- **Ein Beleg „Zu prüfen“** mit Lieferant, Vertragsnummer, Termin als Belegdatum, Fälligkeit, Bezahlung und den Positionen der Vorlage. In der Liste steht er mit „Dauerbeleg“. Du buchst ihn wie jeden Beleg, auch im Bankabgleich mit **Buchen und zuordnen**.
- **Der Vertrag als Datei des Belegs.** Die GoBD verlangen zu jeder Buchung einen Beleg; bei Miete ersetzt der Mietvertrag die monatliche Rechnung. Im [Jahresarchiv](exporte-jahresarchiv.md) liegt er bei jedem Beleg.
- **Höchstens ein Terminbeleg je Termin**, bei Monaten je Monat, auch nach einem Neustart.

Einen ungebuchten Beleg aus einem Dauerbeleg kannst du [löschen](belege-stornieren.md#löschen), etwa für einen mietfreien Monat; Haben legt ihn nicht neu an.

Einen gebuchten Termin hebst du über [Stornieren und neu erfassen](belege-stornieren.md#stornieren-und-neu-erfassen) auf. Die Neuerfassung gehört weiter zur Vorlage und tritt in ihre Periode ein; der stornierte Beleg bleibt mit seinem Verweis stehen.

Eine ältere Neuerfassung ohne Vorlagenverweis erbt Vorlage und Periode erst mit der nächsten Neuerfassung über die Kette; bis dahin zählt die [Planung](bwa-planung.md#grenzen) sie ebenfalls einmal, mit ihrem eigenen Betrag und Datum. In der Liste stehen der stornierte Terminbeleg und seine Neuerfassung getrennt als zwei Belege; das ist die gewollte Historie.

## Vorsteuer nur mit Steuerausweis oder als Kleinbetragsrechnung

- Vorsteuer ziehst du nur aus einer Rechnung ab, die die Umsatzsteuer gesondert ausweist (§ 15 Abs. 1 Satz 1 Nr. 1 und § 14 Abs. 4 Satz 1 Nr. 8 UStG).
- Bei einer Kleinbetragsrechnung bis 250 € wirkt der angegebene Steuersatz wie der gesonderte Ausweis (§ 33 UStDV, UStAE 14c.2 Abs. 1 Satz 10).
- Ein Vertrag gilt als Rechnung, wenn er die Pflichtangaben enthält, bei Miete etwa ein Mietvertrag mit Steuerbetrag nach einer Option zur Umsatzsteuer (§ 9 UStG), oder eine Dauerrechnung des Leasinggebers.

Unter **Umsatzsteuer im Dokument** wählst du, was das Dokument zur Steuer sagt:

- **Gesondert ausgewiesen:** Du trägst Netto (oder **Brutto**) und Umsatzsteuer je Satz ein.
- **Kleinbetragsrechnung,** nur Endbetrag und Steuersatz, höchstens 250 € je Termin: etwa ein Abo „11,90 € monatlich inkl. 19 % USt“.
    - Der Vertrag ist zusammen mit dem Zahlungsbeleg die Rechnung über den einzelnen Termin (§ 31 Abs. 1 UStDV, entsprechend nach UStAE 14.6 Abs. 2); die Grenze gilt deshalb je Termin, über alle Sätze.
    - Du trägst nur das **Brutto** ein. Über 250 € braucht es ein Dokument mit Steuerausweis.
- **Nicht ausgewiesen:** Du trägst je Position nur den **Betrag** ein, etwa für steuerfreie Miete (§ 4 Nr. 12 UStG) oder Versicherungsbeiträge. Der Satz steht fest auf 0 %.
    - Enthält eine ältere Vorlage in derselben Kategorie mehrere Steuersätze, behält sie beim Öffnen ihre bisherigen Sätze.

Gebucht wird wie jeder Beleg; ohne Vorsteuerabzug brutto als Aufwand.

## Ändern, pausieren, beenden

- **Ändern** gilt nur für künftige Belege; angelegte behalten Felder, Beträge und Datei.
    - Eine neue Datei (Nachtrag, neue Dauerrechnung nach einer Mieterhöhung) lädst du unter **Neuer Vertrag oder Nachtrag** hoch.
    - Wird ein anderer Betrag abgebucht, [weist die Bankseite darauf hin](bank-dauerbelege.md#anders-abgebucht-als-im-dauerbeleg). Zwischen Wochen und Monaten wechselst du nur, solange noch kein Beleg entstanden ist.
- **⋯ › Pausieren** hält den Dauerbeleg an. **⋯ › Fortsetzen** macht beim ersten Termin ab heute weiter; Termine aus der Pause holst du nach, indem du **Nächster Beleg am** zurücksetzt.
- **⋯ › Beenden** stoppt die Vorlage: Es entstehen keine Belege mehr, die angelegten bleiben.
    - Bei **Beendet** stehen nur **Endet nach dem** (Ende verschieben) und die Datei zum Speichern. Wer verlängert, verschiebt zuerst das Ende und setzt dann mit **⋯ › Fortsetzen** fort.
    - Termine zwischen Beenden und Fortsetzen entstehen nicht. Alles andere änderst du erst nach dem Fortsetzen. Vorübergehend anhalten geht mit **Pausieren**.
- In der Liste stehen die laufenden Dauerbelege nach ihrem nächsten Termin, darunter die pausierten, zuletzt die beendeten.
- **⋯ › Vorlage löschen** geht nur, solange kein Beleg aus der Vorlage entstanden ist.
- Aus sevDesk übernommene Dauerbelege kommen angehalten an ([Umzug aus sevDesk](sevdesk-vorlagen.md#vorlagen-für-wiederkehrende-belege)); einer ohne Datei lässt sich erst fortsetzen, wenn du den Vertrag hochgeladen hast (bei beendet im Block **Ende verschieben**).

## Grenzen

- **Nur Euro mit festen Beträgen,** ohne § 13b, innergemeinschaftlichen Erwerb, Anlagegut oder nicht abziehbare Geschenke.
- **Positionen** dürfen verschiedene Kategorien tragen; einen Privatanteil gibt es nur als eigene Entnahme, bei Miete und beim Arbeitszimmer auch nach Fläche.
