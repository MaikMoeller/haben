---
title: "Bankumsatz ohne Rechnung direkt buchen"
description: >-
  Direkt buchen im Bankabgleich: alle Buchungsarten, Kostenstellen, Spende, Mahngebühren an Lieferanten und Notiz.
---

# Direkt buchen

Für Umsätze ohne Rechnung oder Beleg klickst du **Direkt buchen**, wählst unter **Buchen als** die Art und klickst **Buchen**. Hinter der Art steht in Klammern ihr Konto; bei Kategorie, Aufladung, Steuerzahlung und Darlehen steht es in den Feldern darunter. Die Konten jeder Art stehen unter [Buchungssätze](buchhaltung-buchungssaetze-bank.md#bankumsätze-ohne-rechnung-oder-beleg).

## Buchungsarten

- **Privat (Entnahme oder Einlage)**, in der GbR mit Auswahl des Gesellschafters; in GmbH und UG stattdessen **Gesellschafter (Verrechnungskonto)**.
- **Spende (privat, Sonderausgabe)**, nur im Einzelunternehmen, siehe unten.
- **Geldtransit (eigenes Konto)**.
- **Umsatzsteuer-Voranmeldung (Zahlung oder Erstattung):** bucht ohne Bezug auf eine Voranmeldung; besser ordnest du die [Voranmeldung](bank-vorschlaege.md#voranmeldung-zahllast-und-erstattung) als offenen Posten zu.
- **Sondervorauszahlung bei Dauerfristverlängerung (Zahlung oder Erstattung)** ([Umsatzsteuer](umsatzsteuer-dauerfrist.md#buchen)).
- **Kontoführung und Bankgebühren**.
- **Mahngebühren und Verzugszinsen (vom Kunden)** aus deinen [Mahnungen](rechnungen-mahnen.md#mahnen).
- **Mahngebühren an Lieferanten (gezahlt)** und **Verzugszinsen an Lieferanten (gezahlt)**, siehe unten.
- **Zinserträge:** Guthabenzinsen auf ein betriebliches Konto, ohne Umsatzsteuer (§ 4 Nr. 8 Buchst. a UStG); mit einbehaltener Kapitalertragsteuer siehe [Zinserträge](bank-steuern-darlehen.md#zinserträge-mit-kapitalertragsteuer).
- **Steuerzahlung oder Erstattung** an Finanzamt oder Gemeinde: [Steuerzahlungen](bank-steuern-darlehen.md).
- **Einnahme oder Ausgabe (Kategorie, Steuersatz):** [Auf eine Kategorie buchen](bank-kategorie.md).
- **Aufladung Guthaben** (nicht in GmbH und UG): [Aufladung eines Guthabens](bank-ueberzahlung.md#aufladung-eines-guthabens).
- **Überzahlung eines Kunden** und **Rückzahlung einer Überzahlung**: [Überzahlung eines Kunden](bank-ueberzahlung.md#überzahlung-eines-kunden).
- **Darlehen:** Auszahlung, Tilgung, Zinsen oder Gebühren, siehe [Darlehen](bank-darlehen.md).
- **Kapitalertragsteuer an das Finanzamt (Ausschüttung)**, nur GmbH und UG.
- **Lohn/Gehalt an Mitarbeiter**, **Lohnsteuer-Anmeldung (Zahlung oder Erstattung)**, **SV-Beiträge an Krankenkasse oder Minijob-Zentrale**: bezahlen eine festgeschriebene [Lohnabrechnung](lohn-buchung.md#buchung). Eine Lastschrift des Finanzamts über genau den Gesamtbetrag einer übermittelten [Lohnsteuer-Anmeldung](lohn-steueranmeldung.md#lohnsteuer-anmeldung) schlägt Haben als „Lohnsteuer-Anmeldung (Zahlung oder Erstattung)“ vor.

## Spende vom Geschäftskonto

Eine **Spende** vom Geschäftskonto ist im Einzelunternehmen eine Entnahme, abziehbar privat als Sonderausgabe (§ 10b EStG). Haben bucht sie auf „Zuwendungen, Spenden“ (SKR03 1840, SKR04 2250); die Summe trägst du mit der Zuwendungsbestätigung in Mein ELSTER als Sonderausgabe ein.

In GmbH und UG gibt es die Auswahl nicht: Dort ist eine Spende Aufwand mit eigenem Abzug (§ 9 Abs. 1 Nr. 2 KStG). Bekommt deine gemeinnützige GmbH oder UG eine Spende, buchst du sie als [Spende (erhalten)](bank-kategorie.md#spende-und-zuschuss).

## Mahngebühren und Verzugszinsen an Lieferanten

Zahlst du sie mit der Rechnung, teilst du die Abbuchung mit **Aufteilen** auf den Beleg und „Mahngebühren an Lieferanten (gezahlt)“ bzw. Verzugszinsen auf. Beides ist Aufwand ohne Vorsteuer, weil kein Entgelt für eine Leistung; die Zinsen stehen in der EÜR als übrige Schuldzinsen (§ 4 Abs. 4a EStG).

## Eigenes Konto und Notiz

**Eigenes Konto:** Bei Privat, Zinserträgen und Verzugszinsen an Lieferanten steht das Feld da, sobald du ein passendes [eigenes Konto](buchhaltung-eigene-konten.md#eigene-zins--und-privatkonten) angelegt hast, auch je Teil einer Aufteilung. Bei Darlehen gilt das Zinskonto am [Darlehen](bank-darlehen.md).

**Notiz:** Beim Buchen, auch je Teil einer Aufteilung, kannst du unter **Notiz (optional)** bis zu 200 Zeichen festhalten, etwa wofür gezahlt wurde. Unter **Zugeordnet** ergänzt oder änderst du sie später (**Notiz hinzufügen**, **Notiz ändern**), auch in abgeschlossenen Jahren, denn die Buchung bleibt unverändert; ein leeres Feld entfernt sie.

Beim Geldtransit steht eine beim Buchen eingetragene Notiz an der Zuordnung des gewählten Umsatzes. Jede Änderung steht im [Änderungsprotokoll](buchhaltung-unveraenderbar.md#änderungsprotokoll). Nach dem Aufheben ist sie nur noch zu lesen und geht nicht auf eine neue Zuordnung über. Die Notiz steht im Jahresarchiv in `bank/zuordnungen.csv` und im [DATEV-Buchungstext](exporte-datev-aufbau.md), nicht im Journal.

Im Journal steht als Buchungstext die Gegenseite mit der Art, etwa „Finanzamt Regensburg · USt-Vorauszahlung“.

Für Ausgaben mit Rechnung gilt: erst den Beleg unter [Belege](belege.md) hochladen und buchen, dann hier zuordnen. Direkt gebuchte Ausgaben haben keine Vorsteuer.

## Kostenstellen und Sphären

Bei Direktbuchungen auf eine Kategorie sowie bei Bank- und Mahngebühren, Verzugszinsen und Zinserträgen kannst du [KOST1 und KOST2](buchhaltung-kostenstellen.md) wählen. Unter **Name und Zweck** legst du die Vorbelegung je Bank- oder Zahlungsdienstleisterkonto fest, etwa für einen Stripe-Shop. Du kannst sie beim Buchen und je Teil einer Aufteilung ändern oder **Ohne Kostenstelle** wählen.

Die Erlös- oder Aufwandszeile erhält die Kennung, die Umsatzsteuer einer Einnahme nur die KOST1 ([Kostenstellen](buchhaltung-kostenstellen-steuer.md#beim-buchen)). Zahlungen auf bereits gebuchte Rechnungen und Belege übernehmen keine eigene Kontovorgabe; wie ihre Steuer, Skonti und Ausbuchungen die KOST1 der Rechnung oder des Belegs übernehmen, steht unter [Kostenstellen](buchhaltung-kostenstellen-steuer.md#beim-buchen).

Bei eingeschalteten [Sphären](buchhaltung-sphaeren.md) braucht jede dieser Buchungen eine KOST1 mit Sphäre.

Schritte, in denen Haben die Gebühr selbst bucht, bieten keine Auswahl: **Zuordnen und Gebühr buchen**, **Rest … als Gebühr**, die Rücklastschriftgebühr und die [automatisch gebuchten PayPal-Gebühren](bank-paypal.md#paypal-gebühren-automatisch-buchen). Sie nehmen die Vorbelegung des Kontos. Hinterlege dort eine KOST1 mit Sphäre, auch neu, wenn du die bisherige archivierst.

Auch beim [Darlehen](bank-darlehen.md) wählst du KOST1 und KOST2, vorbelegt aus dem Darlehen statt aus dem Konto; eine Sphäre verlangt Haben dort nicht.

### Privateinlage und Privatentnahme

Auch bei **Privat** kannst du KOST1 und KOST2 wählen, in GmbH und UG bei **Gesellschafter (Verrechnungskonto)**. Beides ist freiwillig: Nichts ist vorbelegt, weder aus dem Konto noch aus früheren Buchungen, und eine Sphäre braucht es nicht.

Die Kennungen stehen im Journal und im DATEV-Export. Erträge und Aufwendungen [je Kostenstelle](buchhaltung-kostenstellen.md#kostenstellen-auswerten) ändern sie nicht. Mit mehreren [Betrieben](buchhaltung-betriebe-steuer.md#welche-zeile-zu-welchem-betrieb-gehört) zählt der Betrag bei den Entnahmen und Einlagen zum Betrieb der KOST1.
