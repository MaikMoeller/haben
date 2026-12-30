---
title: "Unveränderbar nach GoBD: die Sperren"
description: >-
  Was sich in Haben nach dem Festschreiben nicht mehr ändern oder löschen lässt, wie die Datenbank das sperrt
  und was im Änderungsprotokoll steht.
---

# GoBD: Unveränderbarkeit in der Datenbank

Was festgeschrieben ist, lässt sich nicht mehr ändern oder löschen, auch nicht mit SQL von Hand an Haben vorbei. Die Sperren stecken in der Datenbank selbst, nicht nur in der App.

Mit [getrennten Datenbankrollen](installation-konfiguration.md#getrennte-datenbankrollen) kann auch die laufende App sie nicht abschalten. Ohne die Trennung warnt **Einstellungen › Prüfung und Betrieb › Datenbankzugriff**.

Der Betreiber hat weiterhin vollen Zugriff auf Server und Datenbank. Den Nachweis tragen zusätzlich [Prüfwerte](buchhaltung-siegel.md) und Backups. Wie das technisch umgesetzt ist: [Architektur](architektur-sicherheit.md#unveränderbarkeit-und-manipulationserkennung).

## Was gesperrt ist

| Was | Wirkung |
| --- | --- |
| Buchungen, Rechnungen, Belege, Voranmeldungen | [Ab dem Festschreiben fest](#buchungen-rechnungen-belege-und-voranmeldungen) |
| Bankumsätze, Zuordnungen, Kassenbuch, Fahrtenbuch samt Privatanteil, Pauschalen, AfA, Übermittlungen an ELSTER, Änderungsprotokoll | Nur anhängen: eine Korrektur ist eine neue Gegenzeile |
| Kontoauszüge als Datei | Ab dem Festschreiben fest, samt Datei und Umsätzen; Korrektur nur per Storno |
| Kontakte | Jede Änderung legt eine neue Version an, siehe [Kontakte](#kontakte) |
| Angebote | Nach dem Festschreiben nur noch Antwort des Kunden und Verweis auf die Rechnung änderbar |
| Nummernkreise | Der Zähler kann nicht sinken |
| Anlagen und gemietete Fahrzeuge | Nach der ersten Buchung teilweise fest, siehe [Anlagen](#anlagen-und-fahrzeuge) |
| Zuordnungen im Bankabgleich | Vorzeichen wie der Umsatz, zusammen nicht mehr als der Umsatz |
| Firmendaten | Einige Angaben sind nach Buchungen gesperrt, siehe [Firmendaten](#firmendaten) |

### Buchungen, Rechnungen, Belege und Voranmeldungen

Ab dem Festschreiben sind sie weder änderbar noch löschbar, samt Positionen, Steuerzeilen und Beträgen. Eine Buchung ist festgeschrieben, sobald sie entsteht, und Soll muss gleich Haben sein.

### Kontakte

Jede Änderung legt eine neue Version an. Ein Kontakt ist [löschbar](kontakte.md#archivieren-und-löschen), solange nichts auf ihn verweist; die Versionen bleiben.

### Anlagen und Fahrzeuge

- **Anlagen:** Sobald AfA oder Eröffnung gebucht ist, sind die Grundlagen der Abschreibung fest. Abgang, Sonder-AfA und Wechsel zur linearen AfA gehen nur in ein noch nicht gebuchtes Jahr.
- **Gemietete und geleaste Fahrzeuge:** Nach der ersten Buchung der Privatnutzung sind Listenpreis, Antrieb, Satz, Umsatzsteuer, Beginn und „In Haben ab“ fest.

    Das Ende geht nur in ein noch nicht gebuchtes Jahr ([Anlagen](anlagen-leasing.md#gemietete-und-geleaste-fahrzeuge)).

### Firmendaten

- **Kontenrahmen, Versteuerung und das Einschalten von § 19 UStG** sind gesperrt, sobald im laufenden Jahr gebucht ist.
- **Die Rechtsform** ist ab der ersten Buchung gesperrt, ausgenommen der [Registerstatus eines Einzelunternehmens](einrichtung-rechtsform.md#eingetragene-kaufleute-ek).
- **Bei GmbH und UG** ist der Kontenrahmen ab der ersten Buchung gesperrt.

## Änderungsprotokoll

Im [Jahresarchiv](exporte-inhalt-buchungen.md) zeigt dir `protokoll/benutzer.csv`, wer hinter der Kennung in `protokoll/audit.csv` steht. Das gilt auch für inzwischen entfernte Konten.

Das Änderungsprotokoll hält Zeitpunkt, Kennung, alten und neuen Wert für Änderungen an den wichtigen Daten fest. Dazu zählen:

- Firmendaten, Zertifikate, Voranmeldungen und Übermittlungen,
- Kontakte, Rechnungen, Buchungen, Nummernkreise,
- Belege, Bank, Importe, Zuordnungen und Archivdateien.

Dateien und verschlüsselte Inhalte stehen dort nicht, bei Dateien meist ihr Hash.

### Programmversionen

Haben hält außerdem fest, welche Version von Haben und PostgreSQL wann im Einsatz war. So bleibt nachvollziehbar, welche Programmlogik zu einem Buchungszeitpunkt aktiv war (GoBD, [BMF-Schreiben vom 28.11.2019](https://www.lfst.bayern.de/fileadmin/RESSOURCEN/INFORMATIONEN/Steuerinfos/Weitere_Themen/Aussenpruefung/2019-11-28-GoBD-1.pdf), Rz. 150 und 154).

Den Verlauf siehst du unter **Einstellungen › Prüfung und Betrieb › Version** und im Jahresarchiv (`protokoll/versionen.csv`).
