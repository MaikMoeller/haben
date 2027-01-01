---
title: "Buchungsregeln für Zahlungen"
description: >-
  Eigene Regeln für wiederkehrende Zahlungen: Bedingungen auf Gegenpartei, Betrag und Verwendungszweck, dazu ein
  Buchungsvorschlag auf eine Kategorie. Gebucht wird erst nach dem Bestätigen.
---

# Buchungsregeln für Zahlungen

Eine Buchungsregel erkennt eine Zahlung an ihrem Text oder Betrag und schlägt dafür dieselbe Buchung vor, die du sonst jedes Mal selbst wählst. Sie gilt nur für Zahlungen im Bankabgleich, nicht für Belege oder Rechnungen.

Das Vorbild ist ein Umsatz wie `Erstattung · FBA Inventory Reimbursement · WAREHOUSE_DAMAGE` im Amazon.de-Konto: Die Regel „Verwendungszweck enthält `WAREHOUSE_DAMAGE`“ schlägt „Nicht steuerbare Einnahme“ vor, und du bestätigst ihn mit einem Klick.

## Anlegen und ändern

Die Regeln stehen unter **Einstellungen › Buchungsregeln**. Dort legst du sie an, änderst sie, duplizierst sie, schaltest sie aus und löschst sie. Eine Kopie steht direkt unter der Regel, von der sie stammt. Die Reihenfolge in der Liste ist die Priorität: Die erste passende und buchbare Regel gewinnt.

Eine Regel hat drei Teile:

- **Bedingungen:** Gegenpartei, Betrag oder Verwendungszweck. Du kannst bis zu 20 Bedingungen mischen, auch mehrere zum selben Feld.
- **Verknüpfung:** Alle Bedingungen müssen zutreffen (UND), oder eine genügt (ODER). Ab der zweiten Bedingung steht die Auswahl zwischen den Zeilen; ein Wechsel gilt für alle Bedingungen. Gemischtes UND/ODER gibt es nicht.
- **Geltung:** Oben unter **Regel gilt für** wählst du Alle Konten oder Ausgewählte Konten. Für ausgewählte Konten fügst du mit **Konto hinzufügen** je Konto eine Auswahl hinzu. Private, ausgeschlossene und stillgelegte Konten sind nicht wählbar.
- **Buchungsvorschlag:** Kategorie und Steuersatz, soweit die Kategorie ihn verlangt, optional ein eigenes Konto.

### Bedingungen

| Feld | Vergleiche |
| --- | --- |
| Gegenpartei, Verwendungszweck | ist, ist nicht, enthält, enthält nicht |
| Betrag | ist, ist nicht, größer als, kleiner als |

Text vergleicht Haben ohne Groß-/Kleinschreibung und ohne Leerzeichen am Rand. `ist` meint den ganzen Text, `enthält` einen Teil davon. Der Betrag ist vorzeichenbehaftet: Eingang positiv, Ausgang negativ. `größer als` und `kleiner als` sind strikt.

Eine Regel ohne Betragsbedingung gilt für Ein- und Ausgänge. Wer nur eine Richtung will, ergänzt etwa „Betrag größer als 0“.

## Was eine Regel nicht tut

Eine Buchungsregel **bucht nie von selbst**. Sie erzeugt nur einen Vorschlag; gebucht wird erst mit **Bestätigen** oder **Buchen**. Bereits gebuchte Umsätze ändert eine neue oder geänderte Regel nicht. Sie wirkt auf schon importierte, noch offene Umsätze, sobald du das Konto neu öffnest.

Aus einer Buchungsregel übernommene Vorschläge fließen nicht in die [gelernten Vorschläge](bank-vorschlaege-ohne-rechnung.md#aus-früheren-zuordnungen-gelernt) ein.

Die Regel steht in der Reihenfolge hinter einem Treffer aus Rechnung, Beleg, Dauerbeleg oder Voranmeldung und hinter den festen Vorschlägen aus dem Kontozweck (Geldtransit, Privat, Umsatzsteuer, Minijob, Stammkapital). Sie geht dem [Gelernten](bank-vorschlaege-ohne-rechnung.md#aus-früheren-zuordnungen-gelernt) vor.

## Anzeige im Bankabgleich

- Lässt sich der Vorschlag bestätigen, steht in der Liste das Buchungsziel, daneben klein **Regel**.
- Lässt er sich nicht bestätigen, steht **Regel** mit dem Ziel darunter.
- Im Detailpanel nennt die Begründung die passende Bedingung, etwa „Verwendungszweck enthält `WAREHOUSE_DAMAGE`“, und verlinkt zu **Einstellungen › Buchungsregeln**.
- Der Filter **Mit Vorschlag** zeigt Regelvorschläge mit.

## Grenzen

In dieser Stufe gilt:

- nur Zahlungen, keine Belege oder Rechnungen,
- kein Teilbuchungsvorschlag und keine Zuordnung zu Kreditor oder Debitor,
- kein automatisches Buchen,
- kein gemischtes UND/ODER,
- keine Notiz oder Markierung „beleglos“,
- keine eigenen Kostenstellen: Es gilt die [Vorbelegung des Kontos](bank-direkt-buchen.md#kostenstellen-und-sphären), auch wenn du für diese Gegenpartei bisher andere gewählt hast,
- keine privaten Konten,
- keine [steuerfreien Erlöse nach § 4 Nr. 8–29 UStG](bank-kategorie.md): Dafür braucht jede Buchung Befreiungsvorschrift, Leistungstag und Vollzahlung; das lässt sich nicht in einer Regel vorwegnehmen.

Die Kategorie „Nicht steuerbare Einnahme“ hat in SKR03 das Konto 2742 und in SKR04 das Konto 4970 ([Konten](bank-kategorie.md)). Ob ein konkreter Fall dorthin gehört, entscheidest du mit deiner Steuerberatung.
