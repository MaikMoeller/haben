---
title: "Hash-Kette und Siegel: Änderungen erkennen"
description: >-
  Wie Haben Änderungen an der Datenbank sichtbar macht: Hash-Kette, Siegel, Dateiprüfung, Prüfwert und was du
  bei einem Befund tust.
---

# Manipulationserkennung: Hash-Kette und Siegel

Die [Sperren](buchhaltung-unveraenderbar.md) verhindern Versehen. Wer die Datenbank direkt ändern kann (Betreiber, Wiederherstellung eines Backups), kommt an ihnen vorbei. Hash-Kette und Siegel sorgen dafür, dass das auffällt.

## So prüfst du

1. **Einstellungen › Prüfung und Betrieb › Änderungsprotokoll prüfen** öffnen.
2. **Kette prüfen** klicken: Haben rechnet jeden Hash und jedes Siegel nach.
3. Falls du einen [aufbewahrten Prüfwert](#prüfwert-außerhalb-des-servers) hast: unter **Prüfwert aus Mail oder Jahresarchiv** einfügen und **Vergleichen** klicken.
4. Bei Befunden [nachsehen, was du tust](#wenn-die-prüfung-etwas-findet).

## Was gesichert wird

- **Hash-Kette:** Jeder Eintrag im Änderungsprotokoll trägt eine lückenlose Nummer und den Hash seines Vorgängers. Wird ein Eintrag geändert oder gelöscht, bricht die Kette.
- **Siegel:** Haben hält die Daten eines Datensatzes als Dokument fest und den Hash darüber.
- **Dateien:** Haben vergleicht jede Datei einmal am Tag mit ihrem Hash, siehe [Dateien](#dateien).
- **Bestand:** Für die Zeit vor dem Update, mit dem Haben Kette und Siegel einführte, bezeugt die Kette nichts. Ein Eintrag im Protokoll weist darauf hin.

### Wann ein Siegel entsteht

Beim Festschreiben bekommen ein Siegel:

- jede Buchung, jede Rechnung (samt PDF und Anhängen) und jeder Beleg,
- jede Voranmeldung, jedes Angebot und jede Lohnabrechnung,
- jede gebuchte Anlage und jeder festgeschriebene Kontoauszug.

Schon beim Anlegen bekommen es Zeilen in Kassenbuch, Fahrtenbuch samt Privatanteil, Zuordnungen, Pauschalen und AfA. Ebenso gebuchte Privatnutzung gemieteter oder geleaster Fahrzeuge, Stornos von Kontoauszügen und zurückgenommene [Übernahmen von Rechnungen](rechnungen-fremdsystem.md#falsch-übernommen).

Siegel aus Versionen vor dem Dokument behalten ihren Hash. Das Update legte zu jedem den Text ab, über den er ging, und vermerkte das im Protokoll.

### Dateien

Belege und andere Dateien liegen unter ihrem Hash im Dateisystem. Mit [`STORAGE_ENCRYPTION_KEY`](installation-konfiguration.md#belegdateien-verschlüsseln) sind sie verschlüsselt, unter einem daraus abgeleiteten Namen ([Dateiablage](architektur-dateien.md#dateiablage)). Einmal am Tag liest Haben jede Datei und vergleicht sie mit ihrem Hash.

Nach den GoBD genügt die Ablage im Dateisystem der Unveränderbarkeit nur mit zusätzlichen Maßnahmen (BMF-Schreiben vom 28.11.2019, Rz. 110). Die Prüfung macht eine gelöschte oder veränderte Datei sichtbar. Zurück holt sie nur ein [Backup](installation-wiederherstellen.md).

## Was die Prüfung meldet

„Kette prüfen“ meldet:

- geänderte, gelöschte oder fehlende Einträge im Änderungsprotokoll,
- gelöschte festgeschriebene Datensätze und aufgehobene Festschreibungen,
- Siegel, deren Dokument verändert wurde („Inhalt passt nicht zum Siegel“) oder fehlt, samt PDF, auf das es verweist,
- [veränderte Daten hinter einem heilen Siegel](#daten-weichen-vom-siegel-ab),
- nur anhängbare Zeilen ohne eigenes Siegel, die fehlen oder von ihrem Eintrag im Protokoll abweichen,
- abgeschaltete, fehlende oder veränderte Sperren und Datenbankobjekte, die sie umgehen könnten,
- den letzten Lauf der Dateiprüfung mit der Zahl fehlender, veränderter oder nicht lesbarer Dateien.

### Daten weichen vom Siegel ab

Passen die Daten eines festgeschriebenen Datensatzes nicht mehr zu seinem versiegelten Dokument, meldet Haben „Tabellen weichen vom Dokument ab“. Das Siegel ist dann heil. Geändert wurden die Daten, aus denen Haben liest.

### Viele Befunde und Dateien

Bei mehr als 100 Befunden zeigt Haben die ersten 100 einzeln an. **Dateien prüfen** liest alle Dateien sofort, was bei vielen Belegen dauern kann.

Die Prüfung zeigt auch Anzahl und Größe [verwaister Dateien](installation-backup.md#dokumentenspeicher-prüfen-und-aufräumen). Sie können etwa nach einem abgebrochenen Upload zurückbleiben. Das ist ein Hinweis für den Betrieb. Haben löscht sie bei der Prüfung nicht.

Kann Haben bei einer nur anhängbaren Zeile ohne eigenes Siegel den Eintrag zum Anlegen nicht lesen, nennt es die Nummer des Eintrags im Protokoll. Die übrigen Zeilen derselben Tabelle prüft es weiter.

### Prüfsumme der Sperren

Unter den Befunden steht die **Prüfsumme der Sperren**. Jedes Release nennt sie in den Versionshinweisen auf GitHub. Stimmt sie überein, gleichen die Sperren deiner Datenbank den ausgelieferten.

### Kontenkollisionen

Unter **Kontenkollisionen** nennt die Prüfung außerdem [eigene Konten](buchhaltung-eigene-konten.md), deren Nummer Haben inzwischen selbst verwendet. Ausgenommen ist eine Nummer, die wie das Konto der Elternkategorie zählt. Genannt werden auch archivierte Konten und Konten aus früheren Kontenrahmen.

Liegt die Nummer in einer Gruppe der [Hinzurechnung bei der Gewerbesteuer](gmbh-abschluss-steuern.md#körperschaft--und-gewerbesteuer-gmbh-und-ug), die Elternkategorie aber nicht, steht das dabei.

Eine Kollision ist kein Hinweis auf eine beschädigte Kette, kann aber Auswertungen verfälschen. Kläre die Zuordnung mit deiner Steuerberatung. Archivieren allein löst sie nicht.

## Was die Kette nicht kann

> [!WARNING]
> Die Kette verhindert keine Änderung, sie macht sie sichtbar. Wer vollen Zugriff hat, kann nach einer Änderung auch Kette und Siegel neu berechnen. Wer Sperren abschaltet, Daten ändert und sie unverändert wieder einschaltet, hinterlässt an den Sperren keinen Befund.
>
> Das fällt nur mit einem Prüfwert auf, der außerhalb des Servers liegt. Hebe den Prüfwert deshalb dort auf.

**Nicht abgedeckt** sind stille Änderungen an:

- Daten, die sich ändern lassen und kein Siegel haben, etwa Kontakte und Einstellungen,
- Angaben, die nach dem Festschreiben änderbar bleiben (Bezeichnung einer Anlage, Antwort auf ein Angebot).

Jede Änderung über Haben steht im Änderungsprotokoll. Eine Änderung an Haben vorbei findet die Prüfung dort nicht.

## Prüfwert außerhalb des Servers

Haben schickt den Prüfwert (`Nr. <seq> · <Hash>`) einmal pro Woche per E-Mail an die Adresse für Erinnerungen. Die Mail kommt, wenn sich etwas geändert hat, die Prüfung einen neuen Befund meldet oder es verwaiste Dateien gibt.

- **Inhalt:** Befunde zu Kette, Siegeln, Sperren und Dateien sowie Anzahl und Größe verwaister Dateien. Die Mail meldet auch, wenn die Prüfung scheitert.
- **Abschalten:** Mit eigenem Zugang unter Einstellungen › E-Mail. Beim [Systemversand](einrichtung-email.md#versand-über-den-betreiber) ist sie fest eingeschaltet.
- **Jahresarchiv:** Dort steht der Prüfwert in `protokoll/pruefwert.txt`, außer die [Steuerberatung](steuerberatung.md) lädt es.

Einen aufbewahrten Prüfwert fügst du unter „Änderungsprotokoll prüfen“ ein. Stimmt er, sind die Einträge bis zu dieser Nummer unverändert. Fehlt der Eintrag, wurde ein älteres Backup eingespielt oder es wurden Einträge gelöscht.

### Vergleich beim Test-Restore

Denselben Vergleich macht der wöchentliche [Test-Restore](installation-wiederherstellen.md#test-restore) von selbst, mit dem Prüfwert in jedem älteren Backup. Er ersetzt den Prüfwert außerhalb des Servers nicht:

- Wer am Ziel des Backups alte Stände überschreiben kann, kann auch ihren Prüfwert ändern ([Ziel gegen Löschen schützen](installation-backup-ziel.md#ziel-gegen-löschen-schützen)).
- Wer Datenbank oder App in der Hand hat, kann auch die Anzeige des Ergebnisses fälschen.

Im Zweifel zählen das Log des Backup-Containers und ein Prüfwert, den du selbst aufbewahrt hast.

## Wenn die Prüfung etwas findet

Haben repariert nichts automatisch.

| Befund | Was du tust |
| --- | --- |
| Kette, Siegel oder nur anhängbare Zeilen | [Kette oder Siegel passen nicht](#kette-oder-siegel-passen-nicht) |
| Sperren abgeschaltet, verändert oder umgangen | [Sperren wiederherstellen](#sperren-wiederherstellen) |
| Datei fehlt oder ist verändert | Die Datei aus dem [Backup](installation-wiederherstellen.md#wiederherstellen) zurückholen |
| Prüfung abgebrochen | Über Kette und Siegel sagt der Bericht dann nichts; die Ursache steht in der Meldung und im Log |

### Kette oder Siegel passen nicht

1. Schreibende Zugriffe stoppen.
2. Mit dem Betreiber klären, was passiert ist.
3. Einen außerhalb aufbewahrten Prüfwert vergleichen.
4. Im Zweifel aus einem geprüften [Backup wiederherstellen](installation-wiederherstellen.md#wiederherstellen) und mit der Steuerberatung sprechen.

Geklärt, aber nicht zu beseitigen: [Befund erklären](#befund-erklären).

### Sperren wiederherstellen

Das macht der Betreiber:

1. Schreibende Zugriffe stoppen.
2. Die gemeldeten Objekte mit der Eigentümerverbindung zurücksetzen:
    - Trigger wieder einschalten,
    - gemeldete Vorgaben, Regeln, Zeilensicherheit und fremde Objekte entfernen,
    - gemeldeten Rollen das Ausführen von Triggerfunktionen entziehen (`REVOKE EXECUTE`),
    - fehlende Trigger und Funktionen aus den Migrationen der passenden Version wiederherstellen.
3. Danach neu verbinden, erneut prüfen und einen außerhalb aufbewahrten Prüfwert vergleichen.

Veränderte eingebaute Funktionen von PostgreSQL bringt nur die Wiederherstellung eines frischen Backups zurück.

## Befund erklären

Manche Befunde lassen sich klären, aber nicht mehr beseitigen, etwa ein Siegel, das nach einem Eingriff in die Datenbank fehlt. Der Inhaber vermerkt einen solchen Befund mit **Erklären** und einer Begründung.

Danach steht er unter **Erklärte Befunde** mit Begründung, Datum und Person, getrennt von neuen. Nur neue Befunde melden Prüfung und Mail als Alarm.

Die wöchentliche Mail nennt die Zahl der erklärten Befunde und einzeln jeden Vermerk seit der letzten Mail. Gibt es keinen neuen Vermerk, nennt sie die drei neuesten.

- **Nicht erklären** lassen sich abgeschaltete oder veränderte Sperren, der Kopf der Kette, eine abgebrochene Prüfung, Befunde zu einem Vermerk selbst und Befunde, die keinen Datensatz nennen. Dafür fehlt der Knopf.
- **Prüfwert und Test-Restore:** Der [Test-Restore](installation-wiederherstellen.md#test-restore) schlägt auch bei erklärten Befunden fehl. Der Vergleich mit einem Prüfwert meldet weiter jeden veränderten Eintrag im Protokoll bis zu dieser Nummer.

Ein Vermerk hebt keine Festschreibung auf und ersetzt nicht die Klärung mit der Steuerberatung.

### Wie dauerhaft ein Vermerk ist

Der Vermerk steht im Änderungsprotokoll und lässt sich weder ändern noch löschen.

Einen Vermerk, der im Protokoll fehlt, davon abweicht oder dort einer anderen Person gehört, lässt die Prüfung nicht gelten. Die Mail nennt ihn trotzdem, sofern er im Protokoll steht.

> [!WARNING]
> Kennst du einen Vermerk nicht, hat jemand anders in deine Datenbank geschrieben.

Ein Vermerk gilt **nur für diesen Stand**. Haben hält fest, wie der Datensatz beim Vermerk aussah. Ändert ihn danach jemand, ist der Befund wieder neu, auch bei gleichem Wortlaut.

Bei Datensätzen ohne eigenes Siegel kann das auch ein Update auslösen, das ihnen ein Feld mit Vorgabewert hinzufügt. Dann erklärst du den Befund erneut.
