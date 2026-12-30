---
title: "DATEV-Export für die Steuerberatung"
description: >-
  Buchungsstapel für einen Zeitraum herunterladen, mit getrennten Zeilen oder Steuerschlüssel, und sehen, was
  seit dem letzten Export dazukam.
---

# DATEV-Export für die Steuerberatung

Unter **Einstellungen › Export › DATEV-Export** wählst du ein Jahr, ein Quartal oder einen Monat und für diesen Download die **Umsatzsteuer im Buchungsstapel**.

Bei [abweichendem Wirtschaftsjahr](einrichtung-rechtsform.md#wirtschaftsjahr) gelten Jahr und Quartale ab dessen Beginn: „2026/27“ läuft etwa von Juli 2026 bis Juni 2027, das 1. Quartal von Juli bis September 2026.

## Umsatzsteuer im Buchungsstapel

- **Getrennte Zeilen** (Vorgabe) passen, wenn du die Voranmeldung aus Haben sendest. Die Steuer steht wie im Journal auf eigenen Konten. Der Schlüssel 40 schaltet die Steuerautomatik der Erlöskonten ab.

    Die Salden stimmen, aber für die Voranmeldung in DATEV fehlen der Kanzlei Bemessungsgrundlagen.
- **Mit Steuerschlüssel** wählst du, wenn die Kanzlei die Voranmeldung in DATEV erstellt. DATEV berechnet die Steuer selbst.

> [!WARNING]
> Bei **Mit Steuerschlüssel** prüfe vor dem Herunterladen die Liste der Buchungen, die getrennt bleiben, und gib sie der Kanzlei mit.

Ein Klick auf eine Buchung dieser Liste öffnet das Journal in einem neuen Tab. So bleibt deine Auswahl für den Download erhalten.

## Mit Steuerschlüssel: Schlüssel und Ausnahmen

Haben fasst eine Buchung nur zusammen, wenn sich aus dem Stapel je Konto centgenau die Beträge des Journals ergeben. Getrennt bleiben etwa:

- nicht fällige Umsatzsteuer bei Ist-Versteuerung,
- anteilig abgezogene Vorsteuer und Rundungsdifferenzen.

Bei § 13b mit 7 % greifen die Schlüssel aus der Tabelle nur, wenn die Steuerkonten zu DATEV passen. Auf den üblichen Konten von Haben bleiben diese Buchungen getrennt.

Die Liste nennt auch Einfuhrumsatzsteuer und Buchungen, bei denen die Steuer auf null Cent rundet. Bei **Mit Steuerschlüssel** bleiben für Belegdaten im zweiten Halbjahr 2020 wegen der [zeitabhängigen Steuersätze](https://apps.datev.de/help-center/documents/1018040) auch sonstige Erträge getrennt.

| Mit Steuerschlüssel | Betrag im Stapel | [BU-Schlüssel](https://apps.datev.de/help-center/documents/0907055) für 19 % / 7 % |
| --- | --- | --- |
| Erlös auf Automatikkonto | brutto | keiner, die Automatik bleibt an |
| Eingangsbeleg mit Vorsteuer | brutto | 9 / 8 |
| Leistung aus dem EU-Ausland (§ 13b) | netto | 506 / 507 |
| Leistung aus einem Drittland (§ 13b) | netto | 511 / 512 |
| Bauleistung im Inland als Empfänger (§ 13b) | netto | 526 / 527 |
| Innergemeinschaftlicher Erwerb | netto | 701 / 702 |

Auch bei Storno und Korrektur prüft Haben jede Buchung für sich. Bei gleicher Zuordnung bleibt der Schlüssel gleich.

Direkt gebuchte [sonstige betriebliche Erträge](bank-kategorie.md) gehen sonst bei beiden Varianten brutto mit Schlüssel 3 oder 2 in den Stapel, wenn die Steuer centgenau passt.

## Änderungen nach dem Export

Unter dem Download steht, wann und von wem der gewählte Zeitraum zuletzt exportiert wurde.

Buchst du danach noch etwas mit einem Datum darin, steht dahinter etwa „Seitdem 1 neue Buchung und 1 Storno“.

Unter **Nachträglich gebucht** stehen sie einzeln mit Datum, Beleg und Betrag. Dann braucht die Steuerberatung den Stapel noch einmal oder einen Hinweis auf diese Buchungen.

- **Zeitraum:** Für einen Monat zählt auch der Export seines Quartals oder Jahres.

    Wählst du das ganze Jahr und hast bisher Monate exportiert, nennt Haben den letzten davon und alles, was in schon exportierte Monate nachgebucht wurde; noch nicht exportierte Monate zählen nicht.
- **Storno:** zählt in dem Zeitraum, in dem es gebucht ist, nicht in dem der stornierten Buchung. Eine Stornorechnung zählt mit; eine Rechnungskorrektur und Umbuchungen, die ein Storno auslöst (etwa bei Anzahlungen), sind neue Buchungen.
- **Was als Export zählt:** dein Download über den Knopf in Haben, nicht über einen kopierten Link. Nur der Knopf vergibt und schreibt auch [Personenkonten](exporte-personenkonten.md#personenkonten) fest; fehlen welche, lehnt ein Link ab. Exporte aus Versionen ohne diese Anzeige kennt Haben nicht; bis zum nächsten steht dort „noch kein DATEV-Export festgehalten“.
- **Nur Buchungen:** Änderst du die Darstellung der Umsatzsteuer, Personenkonten, den Sammelkreditor oder die Notiz einer Direktbuchung, sieht ein neuer Stapel auch anders aus, ohne dass es hier steht.
- **Steuerberatung:** Sie sieht dieselbe Angabe in ihrem [Zugang](steuerberatung.md). Dort lädt sie den Stapel mit getrennten Zeilen herunter.

    Das zählt nicht als Export, weil ihr Zugang nichts speichert. Dasselbe gilt für eine Instanz im Nur-Lese-Modus.
