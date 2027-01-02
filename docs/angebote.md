---
title: "Angebote schreiben und mit einem Klick zur Rechnung machen"
description: >-
  Angebote im selben Editor wie Rechnungen schreiben, als PDF versenden und nach der Annahme mit
  einem Klick in eine E-Rechnung umwandeln; Auftragsbestätigungen und Lieferscheine.
---

# Angebote

Unter **Angebote** schreibst du Angebote mit demselben Editor wie Rechnungen. Nimmt der Kunde an, machst du daraus mit einem Klick eine Rechnung.

Das Suchfeld über der Liste filtert nach Nummer, Kunde und Bruttobetrag, ab drei Zeichen auch nach [Positionen und Texten](suche.md#was-sie-findet).

Daneben wählst du einen **Zeitraum** nach Angebotsdatum (Jahr, Quartal, Monat oder eigener) und den Stand:

- **Offen** umfasst auch abgelaufene Angebote, auf die der Kunde nicht geantwortet hat.
- **Angenommen** zeigt angenommene Angebote, die noch nicht vollständig abgerechnet sind. Über eine Auftragsbestätigung abgerechnete bleiben auch hier, ebenso angenommene importierte, die das frühere Programm nicht als vollständig berechnet meldet.
- **Erledigt** sind abgerechnete, abgelehnte und durch eine Revision ersetzte.

Suche und Filter bleiben beim Neuladen und Teilen der Adresse erhalten.

Rechts in jeder Zeile eines eigenen Angebots stehen dieselben Schnellaktionen wie in der [Rechnungsliste](rechnungen-liste.md#rechnungsliste-und-status), **Entwurf löschen** nur bei Entwürfen. [Importierte Angebote](angebote-abrechnen.md#importierte-angebote) haben keine.

## So gehst du vor

1. Öffne **Verkauf › Angebote** und klicke auf **Neues Angebot**.
2. Wähle den Kunden, trage die Positionen ein und prüfe **Gültig bis**.
3. [Schreibe das Angebot fest](angebote-versenden.md#festschreiben) und [sende es](angebote-versenden.md#per-e-mail-senden).
4. Nimmt der Kunde an, [machst du daraus eine Rechnung](angebote-abrechnen.md).

## Angebot schreiben

**Neues Angebot** öffnet den Editor. Die Felder sind dieselben wie bei der [Rechnung](rechnungen.md#so-gehst-du-vor):

- **Kopf:** Kunde und [Ansprechpartner](kontakte-ansprechpartner.md#ansprechpartner), Leistungszeitraum, [Referenznummern](rechnungen-angaben.md#referenznummern), [Lieferanschrift](rechnungen-angaben.md#lieferanschrift).
- **Steuer und Zahlung:** [Umsatzsteuer](rechnungen-umsatzsteuer.md#umsatzsteuer-auf-der-rechnung), Sprache, [Zahlungskonto](rechnungen-zahlungswege.md#zahlungskonto), [Netto- oder Bruttopreise](rechnungen-gliederung.md#nettopreise-oder-bruttopreise).
- **Positionen:** [Positionen](rechnungen.md#positionen) mit Beschreibung, Artikelnummer und [Rabatten](rechnungen-gliederung.md#rabatte), [Gliederung](rechnungen-gliederung.md#überschriften-textzeilen-zwischensummen-und-paketpreise), [§ 35a EStG](rechnungen-steuerhinweise.md#arbeits--maschinen--und-fahrtkosten--35a-estg).
- **Texte:** Kopf- und Fußtext aus [Textbausteinen](rechnungen-texte.md#textbausteine) mit [Platzhaltern](rechnungen-platzhalter.md#platzhalter) wie `{gueltig}`.

## Was ein Angebot zusätzlich hat

- **Gültig bis**, vorbelegt mit 30 Tagen,
- **optionale** und **alternative** Positionen, die nicht zur Summe zählen,
- **[laufende Leistungen](angebote-positionen.md#laufende-leistungen)** wie einen Pflegevertrag mit eigener Summe,
- einen **[Zahlungsplan](angebote-positionen.md#zahlungsplan)**,
- **[Anhänge](angebote-positionen.md#anhänge)** wie AGB oder eine Leistungsbeschreibung.

## Kundenart und Summe

Unter **Kunde** steht die [Kundenart](kontakte-felder.md#kundenart) aus dem Kontakt; ändern lässt sie sich nur dort.

Beim Festschreiben behält das Angebot den Stand von diesem Tag, auch wenn du den Kontakt später änderst. Die Kundenart steht auf der Seite des Angebots, nicht im PDF. Ein Angebot, das schon vor diesem Feld festgeschrieben war, nennt keine.

Die Angebotssumme muss positiv sein. Was du hier einträgst, übernimmt die Rechnung aus dem Angebot (siehe [Antwort und Rechnung](angebote-abrechnen.md#antwort-und-rechnung)).

## Weitere Abschnitte im Editor

Unter den Positionen stehen die Summen.

Darunter stehen eingeklappt **Zahlung** (Zahlungskonto, nur mit mehreren Konten), **Zahlungsplan**, **Steuer und Währung**, **Bestellung und Lieferung**, **Sprache** und **Anhänge**, jeweils mit dem Gesetzten oder der Zahl der Teile und Dateien in der Überschrift.

Ein gespeicherter Plan ist beim Öffnen aufgeklappt; ein Fehler an einem Feld in einem zugeklappten Abschnitt klappt ihn auf.

- **Vorschau** und **Entwurf als PDF** funktionieren [wie bei der Rechnung](rechnungen-entwurf.md#vorschau).
- **Kopieren** im Menü **⋯** legt aus einem gespeicherten Entwurf einen neuen an; so hebst du einen Entwurf als Vorlage für ähnliche Angebote auf.
- Bei [ungespeicherten Änderungen](rechnungen-entwurf.md#ungespeicherte-änderungen) fragt Haben vor dem Verlassen nach, wie bei der Rechnung.

## Danach

<div class="grid cards" markdown>

- :material-file-document-edit-outline:{ .lg .middle } **[Varianten und Zahlungsplan](angebote-positionen.md)**

    Optionen, Bilder, Anhänge, Fremdwährung

- :material-shield-check-outline:{ .lg .middle } **[Festschreiben und senden](angebote-versenden.md)**

    Ändern, nachfassen, ohne USt-IdNr.

- :material-receipt-text-outline:{ .lg .middle } **[Abrechnen](angebote-abrechnen.md)**

    Antwort, Rechnung, Abschläge

- :material-book-open-variant:{ .lg .middle } **[Auftragsbestätigungen](auftragsbestaetigungen.md)**

    Auch in Teilmengen

- :material-truck-outline:{ .lg .middle } **[Lieferscheine](lieferscheine.md)**

    Liefern und gesammelt abrechnen

</div>
