---
title: "Verbinden und abrufen: Schritt 1 und 2 beim Umzug"
description: >-
  Zugang zum alten Programm eintragen, alles abrufen, Fehler beheben, fehlende Dateien klären und offene
  Zeiten aus FastBill und MOCO holen.
---

# Verbinden und abrufen

## Schritt 1: Verbindung

Trag den Zugang ein (API-Schlüssel, Token oder Login, je nach Programm) und klicke **Prüfen und speichern**.

Haben fragt damit einmal beim Anbieter an; klappt das, stimmen die Angaben. Der Zugang wird verschlüsselt gespeichert und steht weder im Änderungsprotokoll noch im Jahresexport.

Haben liest nur und ändert im alten Programm nichts; die einzige Ausnahme ist der Auftrag für den DATEV-Export bei sevDesk, [über die API](sevdesk.md#schritt-3-5-und-6) oder [per Skript](sevdesk-ohne-api.md#sicherung-aus-der-web-oberfläche).

Entferne den Zugang nach dem Umzug in Haben. Das löscht ihn nur in Haben; widerrufe ihn auch beim Anbieter.

## Schritt 2: Abruf

**Alles abrufen** startet den Abruf im Hintergrund; du kannst die Seite verlassen, der Fortschritt aktualisiert sich.

Es läuft immer nur ein Abruf, gleich aus welcher Quelle. Der Abruf hält die Grenzen der API ein und dauert bei einigen hundert Belegen eine Weile.

- **Kontakte:** Gibt es in Haben schon einen Kontakt mit demselben Namen (Groß- und Kleinschreibung egal), der nicht aus derselben Quelle stammt, verknüpft Haben ihn, statt einen zweiten anzulegen; er behält seine Angaben, je nach Programm kommen fehlende dazu. Der Fortschritt zählt das unter „verknüpft“.
- **Belege:** Beträge rechnet Haben in Cent um; maßgeblich sind Brutto und Steuer des Belegs, Netto ergibt sich daraus. Entwürfe bleiben draußen.
- **Fortsetzen:** Ein neuer Abruf überspringt alles, was schon im Archiv liegt, und holt fehlende Belege und Dateien nach. Bei sevDesk trägt er auch den [Zahlungsstand](sevdesk-zahlungen.md#zahlungen) nach, bei Lexware Office dazu [inzwischen gebuchte Belege](lexoffice.md#weiterer-abruf).

Der Schritt ist erledigt, wenn ein Lauf fertig und die Liste der fehlgeschlagenen Belege leer ist.

### Wenn etwas schiefgeht

| Was du siehst | Was du tust |
| --- | --- |
| Lauf mit Fehlermeldung abgebrochen: Zugang ungültig oder Berechtigung fehlt | Zugang und Tarif beim Anbieter prüfen, neu eintragen, **Erneut abrufen** |
| Lauf abgebrochen, etwa nach einem Neustart des Servers oder mit **Abbrechen** | **Erneut abrufen** setzt dort fort |
| Belege in der Liste der fehlgeschlagenen Belege | **Erneut abrufen**; bleibt einer, die Meldung lesen und im alten Programm prüfen |
| Beleg ohne Datei oder mit fehlendem Anhang | **Erneut abrufen**; sonst den [Dateistand](#dateistand) klären. Bis dahin lässt er sich als offener Posten nicht übernehmen |

## Dateistand

Fehlt einem Beleg eine Datei, hält Haben fest, warum. Belegansicht, Abgleich und Jahresexport zeigen den Stand:

| Stand | Wann | Was du tust |
| --- | --- | --- |
| Abruf fehlgeschlagen | Das alte Programm nennt eine Datei, gibt sie aber nicht heraus | **Erneut abrufen** |
| Anhang fehlt | Das PDF ist da, das XML der E-Rechnung fehlt | **Erneut abrufen**. Bei Lexware Office kannst du das XML auch [nachreichen](lexoffice.md#xml-von-xrechnungen); bei eigenen XRechnungen aus einer Sicherung geht nur das |
| Ohne Datei | Der Beleg kam ohne Datei | Datei im alten Programm anhängen und **Erneut abrufen**, bei einem Export neu hochladen; bestätigen lässt sich das nicht |
| Ohne Datei, zu prüfen | sevDesk nennt am Beleg keine Datei | In sevDesk nachsehen; gibt es wirklich keine, in der Belegansicht bestätigen |
| Ohne Datei, bestätigt | Du hast es bestätigt | Nichts; zählt im Abgleich getrennt |
| Ohne Beleg | Die Buchung hat keinen Einzelbeleg (Accountable, Buchungen ohne Beleg aus der Lexware-Office-Sicherung, WISO) | Bei einer Ausgabe aus Accountable oder der Lexware-Office-Sicherung auf Wunsch mit **Buchung ohne Beleg bestätigen** festhalten; sonst bleibt es ein Merkmal der Buchung |

Die Bestätigung speichert Name, Uhrzeit und Notiz und lässt sich mit Grund zurücknehmen; jeder Stand bleibt im Verlauf. Eine Rechnung oder Gutschrift lässt sich nicht als „ohne Datei“ bestätigen.

Die Bestätigung ändert nichts an der Steuer: Für den Vorsteuerabzug braucht es die Rechnung ([§ 15 Abs. 1 Nr. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html)).

## Offene Zeiten (FastBill und MOCO)

Zeiten, die noch auf keiner Rechnung stehen, kommen als [Zeiteinträge](leistungen.md) zum Kunden.

Bei FastBill und MOCO gibt es den Kasten **Offene Zeiten**, sobald der Zugang hinterlegt ist:

1. **Vorschau holen** ruft Zeiten und Projekte ab und zeigt je Kunde Anzahl, Dauer und Summe netto, dazu was nicht geht.
2. **… Zeiteinträge übernehmen** legt sie an. Fehlt ein Kunde in Haben, zuerst **Alles abrufen**.

Ein erneutes Übernehmen aktualisiert offene Einträge, statt sie zu verdoppeln; was in Haben schon abgerechnet ist, bleibt.

Rechne übernommene Zeiten danach nur noch in Haben ab, damit keine zweimal auf eine Rechnung kommt. Was je Programm nicht übernommen wird, steht unter [FastBill](fastbill.md#offene-zeiten) und [MOCO](moco.md#offene-zeiten).

Aus Papierkram kommen die Zeiteinträge mit dem [Jahres-ZIP](papierkram-abbildung.md#zeiteintraege) (kein eigener Kasten); die CSV kennzeichnet nicht, was schon abgerechnet war.

Weiter mit [Schritt 3: Offene Posten übernehmen](umzug-offene-posten.md).
