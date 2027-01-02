---
title: "Eröffnungsbuchungen für Posten aus Lexware Office"
description: >-
  Wie Haben unbezahlte Rechnungen und Belege aus Lexware Office gegen den Saldenvortrag bucht, getrennt nach Ist und
  Soll, und was nicht doppelt zählt.
---

# Eröffnungsbuchungen für offene Posten aus Lexware Office

<a id="eröffnungsbuchungen-für-offene-posten-aus-lexoffice"></a>

Beim [Umzug aus Lexware Office](lexoffice.md) lassen sich unbezahlte Rechnungen und Eingangsbelege übernehmen. Erlös bzw. Aufwand stehen schon in den alten Büchern, deshalb bucht Haben gegen den Saldenvortrag.

Gebucht wird auf den Tag nach dem [Stichtag](umzug-offene-posten.md#stichtag), den ersten Tag in Haben (meist den 1. Januar). Übernommen wird, was am Stichtag offen war, auch wenn es danach bezahlt wurde.

## Die Buchungen

### Offene Rechnung bei Ist-Versteuerung

Die Steuer ist noch nicht angemeldet und wird mit dem Zahlungseingang fällig.

| Konto SKR03 | Konto SKR04 | Soll | Haben |
| --- | --- | --- | --- |
| 1400 Forderungen | 1200 Forderungen | brutto | |
| 1766 / 1761 USt nicht fällig | 3816 / 3811 USt nicht fällig | | Steuer je Satz |
| 9000 Saldenvorträge | 9000 Saldenvorträge | | netto |

### Offene Rechnung bei Soll-Versteuerung

Die Steuer ist schon angemeldet.

| Konto SKR03 | Konto SKR04 | Soll | Haben |
| --- | --- | --- | --- |
| 1400 Forderungen | 1200 Forderungen | brutto | |
| 9000 Saldenvorträge | 9000 Saldenvorträge | | brutto |

### Offener Eingangsbeleg

Die Vorsteuer ist schon angemeldet oder nicht abziehbar.

| Konto SKR03 | Konto SKR04 | Soll | Haben |
| --- | --- | --- | --- |
| 9000 Saldenvorträge | 9000 Saldenvorträge | brutto | |
| 1600 Verbindlichkeiten | 3300 Verbindlichkeiten | | brutto |

### Offene Gutschriften

- **Vom Lieferanten:** Haben bucht sie genauso mit negativem Betrag, also Verbindlichkeiten an Saldenvortrag; mit Vorsteuerabzug ist die Minderung der Vorsteuer schon angemeldet.
- **Aus sevDesk übernommen** (Honorar, Provision): Sie ist ein Eingangsbeleg.
- **Vom Kunden ausgestellt** über deine Leistung: Sie ist deine Ausgangsrechnung ([Erhaltene Gutschrift](rechnungen-fremdsystem-kunden.md#erhaltene-gutschrift)).
- **An einen Kunden:** Sie ist eine Rechnungskorrektur und bucht wie die offene Rechnung mit negativen Beträgen: Forderungen im Haben, bei Ist die Steuer im Soll von „USt nicht fällig“.

## Danach

Die spätere Zahlung wird wie jede andere gebucht. Für die Voranmeldung zählt bei Soll-Versteuerung eine übernommene Rechnung nicht noch einmal, ebenso wenig die Vorsteuer eines übernommenen Belegs.

Steht schon eine [Eröffnung aus dem DATEV-Stapel](umzug-gmbh.md#eröffnung-aus-dem-datev-stapel-gmbh-und-ug) nach dem Belegdatum, entfällt die Buchung: Der Posten steckt im Saldo der Forderungen bzw. Verbindlichkeiten der Eröffnung. Umgekehrt rechnet der Vorschlag der Eröffnung vorher übernommene Posten heraus.
