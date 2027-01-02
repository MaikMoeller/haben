---
title: "Umsatz, Belege und Guthaben am Kontakt"
description: >-
  Vom Kontakt aus abrechnen, Umsatz und Ausgaben je Jahr sehen, Bestell- und Vertragsnummer vorgeben und Restguthaben beim Anbieter verfolgen.
---

# Rechnungen und Belege am Kontakt

Auf der Seite eines [Kontakts](kontakte.md) siehst du, was mit ihm gelaufen ist, und startest neue Belege.

## Vom Kontakt aus abrechnen

Bei eingeschaltetem **Rechnungen schreiben** unter [Einstellungen › Bereiche](einrichtung-fragen.md#bereiche-ausblenden) kannst du Rechnungen am Kontakt schreiben und Zeiteinträge abrechnen.

Oben auf der Detailseite eines Kunden stehen:

- **Rechnung schreiben** öffnet einen Entwurf, in dem der Kunde mit seinen Vorgaben (Format, Sprache, Zahlungsziel, Skonto, [Umsatzsteuer](rechnungen-umsatzsteuer.md#umsatzsteuer-vom-kunden), der vorausgewählte [Ansprechpartner](kontakte-ansprechpartner.md#ansprechpartner), die [Lieferanschrift](kontakte-ansprechpartner.md#lieferanschriften) aus der Vorgabe) schon gewählt ist; bei einem archivierten Kontakt bleibt die Auswahl leer.
- **Zeiteinträge** führt zu seinen [Zeiteinträgen](leistungen.md), wenn der Bereich [eingeschaltet](einrichtung-fragen.md#bereiche-ausblenden) ist. Liegen offene Einträge vor, nennt der Knopf ihre Dauer, etwa „Zeiteinträge · 3:30 offen“; dort legst du Einträge an oder rechnest ab.
- **Weiterberechnungen · 600,00 € offen** steht dort, solange du ihm Teile von [Belegen weiterberechnest](belege-weiterberechnen.md), die noch auf keiner Rechnung stehen, und macht daraus einen Rechnungsentwurf.
- **Offene Rechnungen senden** öffnet die [Übersicht der offenen Rechnungen](rechnungen-raten.md#offene-rechnungen-senden), auch wenn **Rechnungen schreiben** ausgeschaltet ist. Dort liest du auch, wann die Übersicht bei einem Sammelkontakt entfällt.

## Umsatz und Ausgaben

Unter dem Formular zeigt die Detailseite, was mit dem Kontakt gelaufen ist:

- **Umsatz und Rechnungen** (Kunde): festgeschriebene Rechnungen aus Haben und die Einnahmen aus dem Archiv des Umzugs.

    Entwürfe zählen nicht. Storno, Korrektur und Gutschriften an den Kunden mindern im Jahr ihres eigenen Datums; eine [erhaltene Gutschrift](rechnungen-fremdsystem-kunden.md#erhaltene-gutschrift) zählt wie eine Rechnung.
- **Restguthaben:** nur mit Aufladungen, siehe [unten](#restguthaben-beim-anbieter).
- **Ausgaben und Belege** (Lieferant): gebuchte [Belege](belege.md), mit Kategorie und Konto, und die Ausgaben aus dem Archiv. Stornierte und ungebuchte Belege zählen nicht.

Bei Umsatz und Ausgaben stehen oben die Summen je Jahr, netto und brutto; ein Klick auf ein Jahr zeigt seine Einträge.

- **Zugeordnet werden Rechnungen und Belege nur über den Kontakt**, nie über den Namen: Ein zweiter Kontakt mit gleichem Namen zählt nicht mit, ebenso wenig eine Rechnung, ein Beleg oder ein archivierter Beleg ohne Kontakt.
- **Das Jahr ist das Rechnungs- bzw. Belegdatum.** Die Seite ist eine Übersicht, keine EÜR: Zahlungsdatum, Ist- und Soll-Versteuerung spielen keine Rolle.
- Ein [übernommener offener Posten](umzug-offene-posten.md#schritt-3-offene-posten-übernehmen) steht nur einmal da, als Rechnung bzw. Beleg in Haben.

## Restguthaben beim Anbieter

Hast du bei einem Anbieter [Guthaben aufgeladen](bank-ueberzahlung.md#aufladung-eines-guthabens), zeigt sein Kontakt unter **Restguthaben**, was davon übrig ist: jede Aufladung mit den Rechnungen, die du [damit verrechnet](belege-verrechnen.md#mit-einer-aufladung-verrechnen) hast, und ihrem Rest. Verbrauchte Aufladungen stehen eingeklappt darunter.

Aufgehobene Aufladungen und Verrechnungen zählen nicht, ebenso wenig ein Guthaben aus der Zeit vor Haben.

Zahlt dir der Anbieter Guthaben zurück, zieht Haben das hier nicht ab.

Am Bankumsatz steht kein Kontakt. Haben ordnet eine Aufladung deshalb so zu:

1. Ist sie schon mit einer Rechnung verrechnet, gehört sie zu deren Kontakt, auch wenn du über einen Zahlungsdienst gezahlt hast.

    Sind Rechnungen mehrerer Kontakte mit ihr verrechnet, steht sie bei jedem davon mit demselben Rest.
2. Sonst zählt die IBAN der Gegenseite, verglichen mit allen aktiven Bankverbindungen des Kontakts, danach ihr Name, wenn er genauso am Kontakt steht (Groß- und Kleinschreibung egal).

    Tragen mehrere Kontakte dieselbe Angabe, zählt der einzige aktive Lieferant darunter.

Fehlt eine Aufladung, verrechne sie mit einer Rechnung, in der dieser Kontakt als Lieferant gewählt ist. Hast du direkt an den Anbieter gezahlt, kannst du stattdessen seine IBAN als [Bankverbindung](kontakte-bankdaten.md#bankverbindungen) am Kontakt eintragen.

Die IBAN eines Zahlungsdienstes gehört dort nicht hin: Haben behandelt sie dann als Konto des Anbieters, auch beim Überweisen.

## Bestellung und Vertrag

Rechnest du immer unter demselben Vertrag oder derselben Rahmenbestellung ab, trägst du beide am Kunden unter **Weitere Angaben** ein: **Bestellnummer des Kunden** und **Vertragsnummer** (je bis 100 Zeichen).

Neue Rechnungen, Angebote, [Auftragsbestätigungen](auftragsbestaetigungen.md#anlegen) ohne Angebot und [wiederkehrende Rechnungen](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen) beginnen damit, ebenso Rechnungen aus erfassten [Leistungen](leistungen.md).

- Im Beleg stehen sie unter den [Referenznummern](rechnungen-angaben.md#referenznummern) und lassen sich ändern oder leeren, etwa wenn jeder Abruf eine eigene Bestellnummer hat.
- Wechselst du im Entwurf den Kunden, kommen die des neuen; eine selbst eingetragene Nummer bleibt. Als selbst eingetragen gilt auch eine, die am bisherigen Kunden inzwischen anders lautet.
- Eine Änderung am Kontakt gilt für neue Belege. Angelegte Entwürfe und Vorlagen behalten ihre Nummern.
