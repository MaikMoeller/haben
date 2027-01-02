---
title: "Auswertungen: EÜR, offene Posten, Kunden"
description: >-
  Was die Seite „Auswertungen“ zeigt: Ergebnis des Jahres, Einnahmen und Ausgaben je Monat, offene Posten,
  Kunden und Verträge.
---

# Auswertungen

Die Seite „Auswertungen“ zeigt die Einnahmen-Überschuss-Rechnung (EÜR) eines Jahres, Einnahmen und Ausgaben je Monat und die offenen Posten. Als Anlage EÜR an das Finanzamt geht die EÜR unter [Jahreserklärungen](jahreserklaerung-euer.md); DATEV-Export und Jahresarchiv stehen unter [Exporte](exporte.md).

Eine GmbH oder UG bilanziert (§ 238 HGB, § 8 Abs. 1 KStG) und macht keine EÜR.

Bei ihr zeigt die Seite Einnahmen und Ausgaben je Monat nach Zahlung, Überschuss bzw. Fehlbetrag (inkl. Abschreibungen) und die offenen Posten, aber keine EÜR-Tabelle; den Gewinn zeigt der [Jahresabschluss](gmbh-abschluss-bilanz.md).

<img src="screenshot-auswertungen.png" alt="Seite Auswertungen mit Kennzahlen, Säulendiagramm der Einnahmen und Ausgaben je Monat und der EÜR-Tabelle" width="900">

## Überblick

Rechts im Kopf wählst du das Jahr. Über den Kennzahlen steht in einem Satz das Ergebnis, etwa „2026 hast du bisher … Gewinn gemacht“; darunter vier Kennzahlen:

| Kennzahl | Bedeutung |
| --- | --- |
| Einnahmen (netto) | Summe der Monatswerte, ohne Umsatzsteuer |
| Ausgaben (netto) | Summe der Monatswerte, ohne Vorsteuer (Belege ohne Vorsteuerabzug brutto) |
| Gewinn bzw. Verlust | Betriebseinnahmen minus Betriebsausgaben laut EÜR, mit vereinnahmter Umsatzsteuer, gezahlter Vorsteuer und gezahlter Umsatzsteuer; nicht die Netto-Werte der ersten beiden Kennzahlen voneinander abgezogen; darunter stehen die Bruttosummen, aus denen er sich ergibt |
| Offene Forderungen | Summe aller offenen Rechnungen zum gewählten Stand (heute oder 31.12.), mit Anzahl und Zahl der überfälligen |

## Einnahmen und Ausgaben je Monat

Das Säulendiagramm zeigt je Monat die Einnahmen und Ausgaben netto nach Zahlungsdatum, also ohne Umsatzsteuer, Vorsteuer, Umsatzsteuerzahlungen und nicht abziehbare Steuern. Unter **Als Tabelle** stehen dieselben Zahlen mit Überschuss je Monat und Jahressumme.

- **Zählt mit:** Bankgebühren bei den Ausgaben, der Erlös aus dem Verkauf einer Anlage bei den Einnahmen.
- **Zählt nicht:** AfA, Restbuchwerte, Privatnutzung und Entnahmen.

## Wobei brauchst du Hilfe?

<div class="grid cards" markdown>

- :material-bank-outline: **[EÜR nach Zufluss und Abfluss](auswertungen-euer.md)**

    Was zählt, wann, wo.

- :material-map-outline: **[Offene Posten](auswertungen-offene-posten.md)**

    Forderungen, Verbindlichkeiten, Stichtag.

- :material-domain: **[Kunden](auswertungen-kunden.md)**

    Umsatz, Zahlungsdauer, Status.

- :material-book-edit-outline: **[Verträge](auswertungen-vertraege.md)**

    Feste Einnahmen und Ausgaben.

</div>

Außerdem: [Gesamtumsatz nach § 19 UStG](auswertungen-gesamtumsatz.md), [Jahreswechsel](auswertungen-jahreswechsel.md), [Korrektur und Skonto](auswertungen-korrektur.md), [Übernommenes Journal](auswertungen-uebernahme.md).

## Weitere Auswertungen auf der Seite

- die [BWA](bwa.md) und die [Planung](bwa-planung.md#planung),
- die [Kostenstellenauswertung](buchhaltung-kostenstellen.md#kostenstellen-auswerten),
- bei einer steuerbegünstigten GmbH oder UG Ertrag und Aufwand je [Sphäre](buchhaltung-sphaeren.md),
- bei mehreren [Betrieben](buchhaltung-betriebe.md#ergebnis-je-betrieb) eines Einzelunternehmens das Ergebnis je Betrieb und gesamt, mit dem Schalter **Umsatzsteuer** auch Umsatzsteuer, Vorsteuer und Zahllast je Betrieb und für das Jahr die Zahlungen ans Finanzamt je Betrieb,
- die [Liquiditätsvorschau](liquiditaet.md) und die [Vorprüfung](umsatzsteuer-abgeben.md#vorprüfung) eines Monats.

## Grenzen

Die Auswertung ist eine Vorschau und ersetzt nicht die Anlage EÜR. Bekannte Lücken:

- **Zeilennummern** der Anlage EÜR nennt die Auswertung nicht; die ordnet Haben unter [Jahreserklärungen](jahreserklaerung-euer.md) zu.
- **Regelbesteuerte:** Umsätze zu 0 %, Reverse Charge, Drittland und steuerfreie Umsätze landen gemeinsam unter „Umsatzsteuerfreie und nicht steuerbare Betriebseinnahmen“.
- **Soll und [Vorauszahlung](rechnungen-abschlaege.md#vorauszahlung-auf-normale-rechnungen):** Die EÜR berichtigt Netto und Umsatzsteuer schon, wenn die Rechnung durch die Verrechnung erledigt ist, die Voranmeldung erst mit der Leistung. Liegt der Jahreswechsel dazwischen, stimmen beide nur über beide Jahre zusammen überein.
- **GmbH und UG:** Eine übernommene Buchung ohne Forderung oder Verbindlichkeit zählt mit ihrem Datum, auch eine Abschlussbuchung ohne Zahlung wie eine Rückstellung.
- **Private Kfz-Nutzung** rechnet Haben nach der 1-%-Regel ([Firmenwagen](anlagen-firmenwagen.md)) oder mit den Kosten, die du im [Fahrtenbuch](fahrtenbuch.md#privatanteil-buchen) einträgst.
- **Arbeitszimmer:** Es gibt die Jahrespauschale und die Kategorie `arbeitszimmer` ([Pauschalen](pauschalen-arbeitszimmer.md#arbeitszimmer-jahrespauschale)); ob es den Mittelpunkt deiner Arbeit bildet, prüft Haben nicht.

> [!NOTE]
> Lass die EÜR vor der Abgabe von deiner Steuerberatung prüfen, besonders im ersten Jahr mit Haben und wenn du Altbestand aus Lexware Office übernommen hast.
