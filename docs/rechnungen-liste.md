---
title: "Rechnungsliste, Status und ZIP-Download"
description: >-
  Rechnungen suchen und filtern, den Status lesen, als ZIP laden und an der festgeschriebenen Rechnung herunterladen, kopieren oder teilen.
---

# Rechnungsliste und Status

Unter **Rechnungen** findest du alle Rechnungen mit ihrem Status, vom Entwurf bis zur bezahlten.

## Die Liste

Sie zeigt Nummer, Kunde, Datum, Bruttobetrag und Status, neueste zuerst; ein Klick öffnet PDF, Angaben und Zahlungen. Überfällige Rechnungen sind farbig hinterlegt, ✉ markiert per E-Mail versendete, ein Papierflieger [als versendet markierte](rechnungen-versenden.md#anders-versendet).

- **Suchfeld:** filtert nach Nummer, Kunde, Bestell- und Auftragsnummer und Betrag, ab drei Zeichen auch nach [Positionen und Texten](suche.md#was-sie-findet).
- **Viele Rechnungen:** Die Liste zeigt höchstens 500 Rechnungen; Suche, Filter und die Zahlen darüber gelten trotzdem für alle.

Rechts in jeder Zeile lädt **PDF herunterladen** das PDF, **Drucken** öffnet es in einem neuen Tab. Das Menü `⋯`:

- öffnet die Rechnung,
- legt mit **Kopieren** einen neuen Entwurf an (wie **Kopieren** an der [festgeschriebenen Rechnung](#festgeschriebene-rechnung)),
- löscht einen Entwurf nach einer Rückfrage.

Am Handy stehen alle diese Aktionen im Menü `⋯`.

Kann der Browser Dateien teilen, steht bei festgeschriebenen Rechnungen auch [Teilen](#teilen) im Menü und auf der Seite der Rechnung.

## Filtern

Wähle ein Jahr, Quartal, einen Monat oder einen eigenen **Zeitraum** nach Rechnungsdatum. Bei Entwürfen zählt das eingetragene Datum. Beim Neuladen, Zurückgehen und Teilen der Adresse bleiben die Filter erhalten. **Filter zurücksetzen** löscht auch die Suche.

- **Offen** umfasst auch teilbezahlte und überfällige Rechnungen.
- **Erledigt** zeigt bezahlte, ausgebuchte, stornierte, zurückgenommene und aufgehobene Rechnungen.
- **Alle:** Stornorechnungen und Korrekturen siehst du nur hier.
- **Überfällig:** Die Zahl dabei berücksichtigt Zeitraum, Suche und Markenprofil.

Mit mehreren [Markenprofilen](beleggestaltung-marken.md#markenprofile) zeigt die Auswahl **Alle Markenprofile** auf Wunsch nur die Rechnungen eines Profils. Rechnungen ohne Profil zählen zum Standardprofil, festgeschriebene eines gelöschten stehen nur unter allen.

## Status

Den Status leitet Haben aus den Zuordnungen im Bankabgleich und den Bareinnahmen im Kassenbuch ab.

| Status | Bedeutung | Darunter |
| --- | --- | --- |
| Entwurf | Noch nicht festgeschrieben, ohne Nummer. | – |
| Offen | Festgeschrieben, nicht fällig, noch keine Zahlung zugeordnet. | fällig am |
| Teilbezahlt | Ein Teil ist bezahlt, die Fälligkeit ist noch nicht überschritten. | gezahlt von brutto |
| Bezahlt | Der volle Betrag ist im Bankabgleich zugeordnet oder bar eingenommen, gegebenenfalls abzüglich Skonto. | Tag der letzten Zahlung |
| Ausgebucht | Erledigt, mit einem Forderungsausfall (siehe [Ausbuchen](rechnungen-ausbuchen.md#rest-ausbuchen)). | als Forderungsausfall |
| Überfällig | Fälligkeit überschritten und noch etwas offen. | seit wie vielen Tagen, bei Teilzahlung mit dem offenen Rest |
| Storniert | Zu dieser Rechnung gibt es eine festgeschriebene Stornorechnung. | Nummer der Stornorechnung |
| Zurückgenommen | Die Übernahme aus einem anderen Programm war falsch und ist [zurückgenommen](rechnungen-fremdsystem.md#falsch-übernommen). | – |
| Aufgehoben | Die Korrekturen einer [übernommenen](rechnungen-fremdsystem.md) Rechnung heben sie auf und sind mit ihr [verrechnet](rechnungen-fremdsystem-storno.md#korrektur-die-den-rest-aufhebt). | Nummer der letzten Korrektur |
| Storno | Die Stornorechnung selbst. | Nummer der stornierten Rechnung |
| Korrektur | Eine Rechnungskorrektur. | Nummer der korrigierten Rechnung |

## Liste als ZIP

**Als ZIP herunterladen (14)** über der Liste packt alle Rechnungen, die der Filter gerade findet, etwa die eines Kunden aus einem Quartal:

- je Rechnung das PDF, bei XRechnung dazu das XML, etwa `2026-04-14_RE-2026-0034-Müller-GmbH.pdf`. Gleiche Namen bekommen `-2`, `-3` angehängt.
- `rechnungen.csv` mit Nummer, Datum, Name, Netto, Steuer, Brutto (in Euro) und dem Dateinamen. Fehlt eine Datei, steht dort **keine Datei** oder **Datei nicht lesbar**.

Entwürfe fehlen in der ZIP. Eine ZIP fasst höchstens 500 Einträge; findet der Filter mehr, wähle einen kleineren Zeitraum. Alles eines Jahres für die Aufbewahrung enthält das [Jahresarchiv](exporte-jahresarchiv.md#jahresexport).

## Festgeschriebene Rechnung

Eine [ohne PDF übernommene Rechnung](rechnungen-fremdsystem.md#e-rechnung-ohne-pdf) hat nur ihre XML-Datei: Sie steht statt des PDFs auf der Seite (als Angaben aus der Datei), beim Herunterladen, in der ZIP und beim Teilen; **Drucken** entfällt.

Die Detailseite zeigt das PDF, die Eckdaten, unter **Im Journal** die Buchungen und den Anfang der Prüfsumme des PDFs. **PDF öffnen** zeigt es in einem eigenen Tab.

### Der nächste Schritt

Hervorgehoben ist:

- **Rechnung senden**, solange sie noch nicht beim Kunden ist,
- **Zahlungserinnerung erstellen** bzw. **Nächste Mahnstufe**, sobald sie überfällig, nicht [vom Mahnen ausgenommen](rechnungen-mahnen.md#vom-mahnen-ausnehmen) und das [Mahnwesen](rechnungen-mahnen.md#mahnen) eingeschaltet ist,
- oder bei einer stornierten Rechnung **Ersatzrechnung erstellen** ([Ersatzrechnung](rechnungen-korrigieren.md#rechnung-für-dieselbe-leistung-austauschen)).

### Herunterladen

**PDF herunterladen** liefert `<Belegart>-<Nummer>-<Betrieb>.pdf`, etwa `Rechnung-RE-2026-0034-Muster-GmbH.pdf`; **XML herunterladen** `<Belegart>-<Nummer>-cii-<Betrieb>.xml` bzw. mit `-ubl-`.

Der Betrieb ist der Name, der auf der Rechnung steht, auch wenn die Firma inzwischen anders heißt. Beide sind genau die Dateien vom Festschreiben.

### Was noch auf der Seite steht

- **Aufklappen:** **Rest ausbuchen**, **Lieferscheine** und **Anhänge** stehen zum Aufklappen in einer Karte; Lieferscheine und Anhänge sind offen, sobald es welche gibt.
- **Lieferscheine** zeigt die Lieferscheine aus der Rechnung und die, die sie abrechnet. **Lieferschein anlegen** legt dort einen Entwurf mit Positionen und Mengen an, ohne Preise; festgeschrieben bekommt er eine eigene Nummer ([Lieferscheine](lieferscheine.md#lieferscheine)).
- **Enthaltene Weiterberechnungen** nennt die Belege, aus denen Posten [weiterberechnet](belege-weiterberechnen.md) sind, mit Kostenanteil und Verkaufspreis. Das steht nur in Haben, nicht auf der Rechnung.
- **Dokumentenarchiv:** Mit einer [Ablage](dokumentenarchiv.md) steht unter den Eckdaten der Stand der Übertragung.

### Zahlungen

Unter **Zahlungen** stehen die Zahlungen aus dem [Bankabgleich](bank.md) und dem [Kassenbuch](kasse-rechnung.md#rechnung-bar-bezahlt). Solange die Rechnung offen ist, führt:

- **Barzahlung in der Kasse erfassen** ins Kassenbuch, wenn die Kasse [eingeblendet](einrichtung-fragen.md#bereiche-ausblenden) ist,
- **Zahlung von Hand eintragen** zum [Umsatz von Hand](bank-von-hand.md#von-rechnung-oder-beleg-aus), mit einem Konto für Umsätze von Hand.

### Kopieren

**Kopieren** legt einen neuen Entwurf an. Er übernimmt alles außer Datum (heute), Nummer, Leistungszeitraum, Kurs, Anhängen, den Angaben zu [Pflichtfeldern](rechnungen-artikel.md#pflichtfelder) und dem Bezug zu einem Angebot oder zu Lieferscheinen samt Wareneingang; aus „bereits bezahlt“ wird Überweisung.

Auch eine stornierte Rechnung und ein Entwurf lassen sich kopieren, Storno, Korrektur, Abschlags- und Schlussrechnung nicht.

## Teilen

**Teilen** öffnet das Teilen-Menü deines Geräts mit der Rechnung, etwa um sie nach dem Termin per Messenger zu schicken. Es gibt den Punkt auch bei Angeboten, Auftragsbestätigungen und Lieferscheinen und in der Karte **Mahnungen** der Rechnung.

- **Dieselbe Datei** wie beim Herunterladen, ohne die [Anhänge](rechnungen-versenden.md#zusätzliche-anhänge), die in der E-Mail als eigene Dateien mitgehen.
- **XRechnung:** PDF und XML gehen mit, denn das XML ist die Rechnung. Chrome und Edge teilen keine XML-Dateien; Haben bietet dort das Herunterladen an.
- **Nicht teilbar:** Entwürfe, und eine Mahnung, solange die Rechnung [vom Mahnen ausgenommen](rechnungen-mahnen.md#vom-mahnen-ausnehmen) ist.
- **Fehlt der Punkt**, kann dein Browser keine Dateien teilen, etwa Firefox am Rechner und unter Android. Außerdem braucht es HTTPS.

Haben erfährt nicht, an wen du teilst und ob es ankommt. Die Rechnung gilt danach nicht als versendet; das trägst du mit [Als versendet markieren](rechnungen-versenden.md#anders-versendet) nach.
