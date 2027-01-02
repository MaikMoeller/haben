---
title: "Bestellnummer und Lieferanschrift auf der Rechnung"
description: >-
  Referenznummern wie Bestellung, Vertrag oder Projekt in die richtigen Felder der E-Rechnung schreiben und eine abweichende Lieferanschrift angeben.
---

# Referenznummern und Lieferanschrift

Beides trägst du im [Rechnungseditor](rechnungen.md#so-gehst-du-vor) unter **Bestellung und Lieferung** ein, in der [Auftragsbestätigung](auftragsbestaetigungen.md#anlegen) die Nummern unter **Referenznummern**.

## Referenznummern

Viele Auftraggeber verlangen ihre Bestell- oder Vertragsnummer auf jeder Rechnung und weisen Rechnungen ohne sie zurück; ihre Software sucht sie in einem eigenen Feld der E-Rechnung, nicht im Freitext.

1. Unter **Bestellung und Lieferung** die **Art der Referenz** wählen und die **Nummer** eintragen (bis 100 Zeichen).
2. **Referenz hinzufügen** gibt die nächste Zeile. Jede Art geht einmal, alle zusammen auch.

| Art | Feld der E-Rechnung | Im PDF (Kopfblock) |
| --- | --- | --- |
| Bestellung (vom Käufer) | BT-13 | Ihre Bestellung (Your order) |
| Vertrag | BT-12 | Vertrag (Contract) |
| Projekt | BT-11 | Projekt (Project) |
| Auftrag (vom Verkäufer) | BT-14 | Unser Auftrag (Our order) |
| Lieferschein | BT-16 | Lieferschein (Delivery note) |
| Wareneingang | BT-15 | Wareneingang (Goods receipt) |
| Ausschreibung / Los | BT-17 | Ausschreibung / Los (Tender or lot) |
| Abrechnungsobjekt | BT-18 | Abrechnungsobjekt (Invoiced object) |
| Buchungsreferenz des Käufers | BT-19 | Ihre Buchungsreferenz (Your accounting reference) |

- **Rahmenvertrag, Abruf, Kommission:** Der Rahmenvertrag gehört unter Vertrag, der Abruf daraus unter Bestellung, die Kommission oder das Bauvorhaben unter Projekt.
- **Abrechnungsobjekt:** Du kannst dazu angeben, was die Nummer bezeichnet, etwa einen Zählpunkt oder ein Kfz-Kennzeichen (Kennungsschema, BT-18-1).
- **Nicht in den Kopftext:** Die Nummern gehören hierher. Der Kopftext steht in der E-Rechnung nur als Freitext, den keine Software auswertet.
- **Vom Kunden:** Bestellung und Vertrag beginnen mit der [Vorgabe am Kontakt](kontakte-rechnungen.md#bestellung-und-vertrag). Ändern oder leeren kannst du sie an jedem Beleg.

### Welche Belege die Nummern übernehmen

- Storno und Korrektur übernehmen alle Nummern, ebenso eine Schlussrechnung, die du an der Abschlagsrechnung beginnst.
- Eine Rechnung aus einem Angebot auch, als Auftrag die des Angebots oder die Angebotsnummer.
- Eine Rechnung zur [Auftragsbestätigung](auftragsbestaetigungen.md#rechnungen-zur-auftragsbestätigung) auch, bis auf die Lieferscheinnummer, als Auftrag deren Auftragsnummer oder die Nummer der Bestätigung.
- Der [Lieferschein](lieferscheine.md#lieferscheine) zur Rechnung zeigt sie bis auf die Lieferscheinnummer auch.

Eine [Rechnung aus mehreren Lieferscheinen](lieferscheine.md#rechnung-aus-lieferscheinen) nennt jeden an seinen Positionen; die Referenz „Lieferschein“ bleibt leer, weil die E-Rechnung dort nur eine Nummer vorsieht (BT-16).

## Lieferanschrift

Geht die Ware nicht an die Rechnungsanschrift, sondern etwa an ein Lager oder eine Baustelle, wählst du unter **Bestellung und Lieferung** die **Lieferanschrift**:

- **Gespeicherte Anschrift:** eine der [Lieferanschriften am Kontakt](kontakte-ansprechpartner.md#lieferanschriften); eine Vorgabe dort steht beim Wählen des Kunden schon drin.
- **Abweichende Lieferanschrift:** Empfänger, Straße, PLZ, Ort und Land.

Der Beleg speichert die Lieferanschrift als Kopie und zeigt sie im PDF und in der E-Rechnung. Storno, Korrektur, Rechnung aus einem Angebot und Lieferschein übernehmen sie.

Die Umsatzsteuer richtet sich weiter nach dem Kunden. Liegt die Lieferanschrift in einem anderen Land, zeigt der Editor einen Hinweis, und du prüfst die gewählte Umsatzsteuer.
