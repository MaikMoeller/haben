---
title: "Backup und Updates"
description: >-
  Das Backup von Haben: was es sichert, wann es läuft, Jahresarchive ohne Haben lesen und den
  Dokumentenspeicher prüfen und aufräumen.
---

# Backup und Updates

## Wobei brauchst du Hilfe?

<div class="grid cards" markdown>

- :material-server-outline: **[Zweites System](installation-backup-ziel.md)**

    SFTP, rclone, Löschschutz.

- :material-shield-check-outline: **[Wiederherstellen](installation-wiederherstellen.md)**

    Test-Restore, Notfall, Umzug.

- :material-rocket-launch-outline: **[Updates](installation-updates.md)**

    Aktualisieren und zurücknehmen.

</div>

## Backup und Wiederherstellen

Ein Update lässt sich nicht einfach zurücknehmen: Migrationen ändern die Datenbank und laufen nicht rückwärts. Zurück geht es nur mit dem alten Image **und** dem Backup von vor dem Update. Das Backup läuft im Container `tristanteu/haben-backup`:

| | Compose | Quadlets |
| --- | --- | --- |
| Zeitplan | Dienst `backup`, täglich um `BACKUP_TIME` (Standard 03:15, Zeitzone Europe/Berlin), [Uhrzeit ändern](#uhrzeit-des-backups-ändern) | `haben-backup.timer` startet `haben-backup.container` täglich um 03:15 Uhr, ein verpasster Lauf wird nachgeholt (`Persistent=true`), [Uhrzeit ändern](#uhrzeit-des-backups-ändern) |
| Backup jetzt | `docker compose exec backup backup.sh` | `systemctl --user start haben-backup` |
| Protokoll | `docker compose logs backup` | `journalctl --user -u haben-backup` |
| Stand | `docker compose exec app haben status`: Version, ERiC, letzte erfolgreiche Sicherung und Speicher (`--json` für Skripte, dort auch unter `anstehend` überfällige Rechnungen und nächste Frist; das Feld `schema` steigt, wenn ein Feld entfällt oder seine Bedeutung ändert) | `podman exec haben-app haben status` |
| Passwort des Backups | `RESTIC_PASSWORD` in `.env` | Secret `haben-restic-password` |
| Repository auf einem zweiten System | `RESTIC_REPOSITORY` in `.env` | `RESTIC_REPOSITORY` in `~/.config/haben/backup.env` |
| Test-Restore | alle `RESTORE_CHECK_DAYS` Tage (`.env`, Standard 7) | alle `RESTORE_CHECK_DAYS` Tage (`backup.env`, Standard 7) |

Jeder Lauf sichert einen geprüften Dump der Datenbank und die Belegdateien verschlüsselt mit restic.

- **Aufbewahrung:** Es bleiben 14 tägliche, 24 monatliche und 11 jährliche Stände; die Jahresstände decken die längste Aufbewahrungsfrist ab, 10 Jahre für Bücher und Aufzeichnungen (§ 147 Abs. 3 AO).
- **Nicht dabei** sind die Volumes `caddy`, `eric` und `eric-log` und die Schlüssel.

Ergebnis und Ziel stehen unter **Einstellungen › Prüfung und Betrieb** und in der [Verfahrensdokumentation](verfahrensdokumentation.md). Schlug der letzte Lauf fehl oder lief seit zwei Tagen keiner durch, warnt die Übersicht, und `docker compose ps` zeigt den Dienst `backup` als `unhealthy`.

> [!IMPORTANT]
> Sichere diese Werte getrennt vom Server, zum Beispiel im Passwortmanager, und verwende sie beim Wiederherstellen unverändert:
>
> - `HABEN_ENCRYPTION_KEY` (Compose: `ENCRYPTION_KEY`, Quadlet-Secret: `haben-encryption-key`): Ohne ihn sind ELSTER-Zertifikat, PIN, Mail-Zugänge, Bankabruf, die Zugänge zu Zahlungsdienstleistern, Stores und Marktplätzen, die Schlüssel für Lexware Office und sevDesk und der in den Einstellungen hinterlegte Schlüssel der KI-Auslesung im Backup nicht lesbar; die Zugänge trägst du dann neu ein. Was dann gilt, steht für Banken über Enable Banking unter [Zustimmung](bank-verbinden.md#zustimmung), für Zahlungsdienstleister, Stores, Etsy und Amazon unter [Zugang nicht mehr lesbar](bank-verbindungen-api.md#zugang-nicht-mehr-lesbar).
> - `STORAGE_ENCRYPTION_KEY` (Quadlet-Secret: `haben-storage-key`), falls gesetzt ([Belegdateien verschlüsseln](installation-konfiguration.md#belegdateien-verschlüsseln)): Ohne ihn sind alle Belege verloren, auch im Backup. Nach einem Wechsel oder dem Ausschalten auch den bisherigen, solange es Backups von vorher gibt.
> - `BETTER_AUTH_SECRET` (Compose: `AUTH_SECRET`, Quadlet-Secret: `haben-auth-secret`): Ohne ihn sind Authenticator-Schlüssel und Wiederherstellungscodes nicht lesbar; die Passwort-Anmeldung mit aktiviertem Authenticator scheitert. Ein vorhandener Passkey bleibt nutzbar.
> - `RESTIC_PASSWORD` (Quadlet-Secret: `haben-restic-password`): Ohne dieses Passwort lässt sich das Backup nicht öffnen.

### Jahresarchive ohne Haben lesen

Mit der aktuellen Vorlage sichert der Backup-Dienst zusätzlich zwei [Jahresarchive](exporte-jahresarchiv.md#jahresexport) als `Haben-<Jahr>.zip`, für das laufende und das vorige Kalenderjahr. Ältere Jahre bleiben im Dump und in den Belegdateien. Die App muss während des Exports laufen.

Der Export folgt auf den Dump. Eine Änderung nach dem Dump kann schon im ZIP stehen. Kommt während der Erstellung eines ZIPs eine Buchung hinzu, verwirft der Dienst dieses ZIP. So haben Journal und DATEV-Stapel denselben Buchungsstand.

App und Backup brauchen dafür ein gemeinsames Volume unter `/run/haben-export`. Fehlt es, sichert das Backup weiter Datenbank und Belege, meldet aber jedes Mal fehlende Jahresarchive. In einer älteren Installation ergänzt du es einmal:

- **Compose:** nur `compose.yml` neu laden ([Docker Compose](installation-docker.md#docker-compose)), nicht `.env`, dann `docker compose up -d`.
- **Quadlets:** `Volume=haben-backup-export:/run/haben-export` in `haben-app.container` und `Volume=haben-backup-export:/run/haben-export:ro` in `haben-backup.container` eintragen, dann `systemctl --user daemon-reload` und `systemctl --user restart haben-app`.
- **Synology, TrueNAS, Coolify:** die aktuelle YAML einfügen und deine Werte aus der bisherigen übernehmen.
- **Unraid:** in der **Advanced View** bei **Extra Parameters** ergänzen, in `haben` `-v haben-backup-export:/run/haben-export`, in `haben-backup` `-v haben-backup-export:/run/haben-export:ro`. Lade die Vorlagen nicht neu, das überschreibt deine Schlüssel.

Für die Archive gilt:

- Im ZIP liegen die Originale, `buchungen/journal.csv` und der [DATEV-Stapel](exporte-datev.md#datev-export-für-die-steuerberatung) unter `datev/EXTF_Buchungsstapel.csv`. Der Stapel gehört zum laufenden bzw. vorigen **Wirtschaftsjahr**. Die genauen Daten stehen in `LIESMICH.txt`.
- Fehlt die Berater- oder Mandantennummer, nennt `LIESMICH.txt` den Platzhalter, den die Kanzlei vor dem Import ersetzen muss. Das Backup vergibt keine Personenkonten. Fehlt bei eingeschalteten Personenkonten auch nur eine festgeschriebene Nummer, verwendet der ganze Stapel die Sammelkonten.
- Das Erstellen kostet Zeit und vorübergehend Platz für beide ZIPs neben dem Dump. Mit `BACKUP_EXPORT=false` beim Dienst `backup` schaltest du es ab. Mit `STORAGE_ENCRYPTION_KEY` entfällt der Export immer, damit Belege im Backup nur mit diesem Schlüssel lesbar bleiben.
- Bei einem Exportfehler sichert restic weiterhin Dump, Belegdateien und jedes vollständige ZIP. Den Hinweis zeigen **Einstellungen › Prüfung und Betrieb** und `haben status`. Prüfe, ob die App läuft und nur App und Backup dasselbe Volume unter `/run/haben-export` haben. Wer auf den Socket darin zugreifen kann, kann die Archive lesen.

Auf dem zweiten Rechner brauchst du restic, die Adresse und Zugangsdaten des Repositorys und das Backup-Passwort. Für ein Ziel über rclone brauchst du auch dort rclone mit der passenden Konfiguration.

Zum Entpacken und Prüfen nutzt die Anleitung `unzip` und `sha256sum`. Setze `RESTIC_REPOSITORY` auf dein Ziel und ersetze `SNAPSHOT` durch die Kennung aus der Liste und `2026` durch das gewünschte Jahr.

```bash
umask 077
export RESTIC_REPOSITORY=/pfad/zum/repository
restic snapshots --tag haben
ziel=$(mktemp -d)
restic restore SNAPSHOT --target "$ziel" --include '/var/lib/haben-backup/stand/Haben-*.zip'
cd "$ziel/var/lib/haben-backup/stand"
unzip Haben-2026.zip -d 2026
cd 2026
sha256sum -c pruefsummen.sha256
```

Die ZIPs und die entpackten Dateien sind unverschlüsselt. Bewahre sie geschützt auf und lösche sie nach Gebrauch.

### Uhrzeit des Backups ändern

Laufen viele Instanzen auf einem Server, verteilst du die Zeiten, damit nicht alle Backups gleichzeitig Platte, Prozessor und Backup-Ziel belasten.

**Compose:** Trag `BACKUP_TIME=02:40` (Form `HH:MM`, 00:00 bis 23:59) in die `.env` ein und erstelle den Dienst neu. `--no-deps` lässt App und Datenbank unberührt:

```bash
docker compose up -d --no-deps backup
```

Mit dem [Werkzeug für mehrere Instanzen](installation-instanzen-werkzeug.md#mit-dem-werkzeug) erledigt `backup-zeit` beides und prüft die Form vorher:

```bash
bun deploy/instanzen/haben-instanzen.ts backup-zeit firma1 02:40
```

Bei neuen Instanzen setzt `neu <name> <domain> --backup-zeit 02:40` die Zeit gleich beim Anlegen. Läuft gerade ein Backup, bricht das Neuerstellen des Dienstes es ab: Ändere die Zeit also nicht mitten im Lauf (`docker compose logs backup`).

**Quadlets:** Ändere `haben-backup.timer` nicht selbst, sonst lässt sie sich nicht mehr unverändert neu herunterladen. Lege die Zeit in einem Drop-in ab, `~/.config/systemd/user/haben-backup.timer.d/zeit.conf`:

```ini
[Timer]
OnCalendar=
OnCalendar=*-*-* 02:40:00
```

Die leere Zeile `OnCalendar=` setzt die Liste der Vorlage zurück; ohne sie liefe das Backup um 03:15 und um 02:40. Die Uhrzeit gilt in der Zeitzone des Servers. Danach:

```bash
systemctl --user daemon-reload
systemctl --user restart haben-backup.timer
systemctl --user list-timers haben-backup.timer
```

`list-timers` zeigt in der Spalte `NEXT`, wann der nächste Lauf ansteht. Mit [automatischen Updates](installation-updates.md#automatische-updates-mit-quadlets) muss `podman-auto-update.timer` am selben Tag nach dem Backup laufen.

### Dokumentenspeicher prüfen und aufräumen

Bricht ein Upload nach dem Speichern der Datei ab, kann eine Datei ohne Verweis zurückbleiben. Die tägliche Vollprüfung zählt solche Dateien und Reste abgebrochener Schreibvorgänge (`.tmp`), sobald sie älter als 24 Stunden sind. Sie löscht nichts. Unter **Kette prüfen**, in der Wochenmail und in `haben status` siehst du die Anzahl und den belegten Platz.

In `haben status --json` steht unter `speicher.verwaist` der letzte Stand mit `dateien`, `bytes` und `stand`. Bis zur ersten Zählung ist der Wert `null`. Bricht das Auflisten ab, bleibt der Wert für diesen Lauf ebenfalls `null` und das Log nennt die Ursache. Die Befunde zu fehlenden oder veränderten Dateien bleiben erhalten.

Mit [`FILE_CHECK_TIME`](installation-konfiguration.md#umgebungsvariablen) kannst du die Prüfung zeitlich vom Backup trennen. Trage etwa `FILE_CHECK_TIME=02:00` in die `.env` ein und erstelle den Dienst mit `docker compose up -d --no-deps app` neu. Wenn du eine ältere Compose-Vorlage verwendest, ergänze unter `app.environment` die Zeile `FILE_CHECK_TIME: ${FILE_CHECK_TIME:-}`.

Haben prüft beim ersten stündlichen Lauf ab 02:00 Uhr Berliner Zeit. Termine zwischen 23:00 Uhr und Mitternacht holt Haben nötigenfalls in der ersten Stunde des Folgetags nach. Ohne Angabe ist die Prüfung 24 Stunden nach dem letzten Lauf wieder fällig.

Mit diesem Befehl siehst du den aktuellen Bestand, ohne etwas zu löschen.

```bash
docker compose exec app haben dateien-aufraeumen
```

Prüfe die Liste und deine letzte Sicherung. Wenn du die verwaisten Dateien löschen willst, führe den Befehl mit `--loeschen` aus.

```bash
docker compose exec app haben dateien-aufraeumen --loeschen
```

Bei Quadlets ersetze `docker compose exec app` durch `podman exec haben-app`. Der Befehl prüft die Verweise vor dem Löschen erneut. Dateien, die inzwischen zu einem Datensatz gehören, bleiben erhalten. Für jede gelöschte Datei gibt der Befehl Hash oder Namen des temporären Rests und die Größe aus. Die nächste Vollprüfung aktualisiert die Anzeige.
