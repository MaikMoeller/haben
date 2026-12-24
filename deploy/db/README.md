# haben-db

Datenbank für [Haben](https://github.com/Speicherstadt/haben), die selbst gehostete Buchhaltung: das offizielle Image `postgres:19`, dazu die Programme der älteren PostgreSQL-Versionen ab 16.

Findet der Container beim Start im Volume einen Datenbestand einer älteren Version, hebt er ihn mit `pg_upgrade --copy` auf die Version des Images an und startet danach wie `postgres`. Ein Update auf ein neues PostgreSQL ist damit nur noch ein neues Image:

- Der alte Bestand bleibt unverändert erhalten und liegt danach in `<alte Version>/docker` im Volume, der neue in `<neue Version>/docker`.
- Schlägt das Upgrade fehl, bricht der Container ab und lässt alles, wie es war; das bisherige Image startet mit demselben Volume wie vorher.
- Kodierung, Locale, Prüfsummen, `pg_hba.conf` und Einstellungen aus `ALTER SYSTEM` übernimmt der neue Bestand vom alten.

Das Volume gehört nach `/var/lib/postgresql/data` (wie bei den älteren postgres-Images und in Habens `compose.yml` und Quadlet) oder nach `/var/lib/postgresql` (Vorgabe von `postgres` ab 18). Umgebungsvariablen wie beim offiziellen Image (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`).

- Compose: Dienst `db` in [`deploy/compose.yml`](https://github.com/Speicherstadt/haben/blob/main/deploy/compose.yml).
- Podman Quadlets: [`haben-db.container`](https://github.com/Speicherstadt/haben/blob/main/deploy/quadlet/haben-db.container).
- Anleitung und Aufräumen danach: [Backup und Updates › PostgreSQL-Update](https://haben.app/installation-backup.html#postgresql-update).

Die Tags folgen Haben (`:latest`, `:0.2`, `:0.2.0`, `:next`).

## Verschlüsselte Datenbank im Testbetrieb

Diese Stufe von [#3450](https://github.com/Speicherstadt/haben/issues/3450) ist ab Werk aus. Erprobe sie nur mit einem leeren Testvolume auf einem eigenen Linux-Testrechner. Der normale Start bleibt unverändert. Eine bestehende Datenbank lehnt der Testbetrieb ab. Die App kann den Schlüssel noch nicht liefern.

Datenverzeichnis und WAL liegen in einem LUKS2-Abbild auf dem Volume. Wer nur das Volume oder einen Snapshot davon besitzt, sieht den Inhalt der Datenbank ohne den Schlüssel nicht. Root auf dem laufenden Host kann die geöffnete Datenbank lesen. Belegdateien, getrennt gespeicherte Protokolle und Backups liegen außerhalb des Abbilds. Der Schutz des Dumps mit dem Kundenschlüssel folgt in einer eigenen Stufe.

Für Compose ergänzt [compose.db-sperre.yml](https://github.com/Speicherstadt/haben/blob/main/deploy/compose.db-sperre.yml) den Dienst `db` um `SYS_ADMIN`, ein gelockertes AppArmor-Profil und Zugriff auf Loop- und Device-Mapper-Geräte des Hosts. Das kommt einem privilegierten Container nahe. `DB_DM_MAJOR` ist die Nummer von `device-mapper` in `/proc/devices`. `DB_UNLOCK_DIR` enthält die drei Dateien für den internen TLS-Port. Veröffentliche den Port nicht.

Im Helm-Chart ist `postgresql.unlockSecret` der Name eines vorhandenen Secrets mit denselben Dateien. Dieser Wert setzt eine interne Datenbank, `networkPolicy.enabled` und einen Cluster voraus, der die Richtlinie durchsetzt und einen privilegierten Datenbank-Pod zulässt. An Port 5433 darf nur der App-Pod dieser Installation.

- `tls.crt` und `tls.key` sind Zertifikat und privater Schlüssel für den Dienstnamen der Datenbank. Der Client muss Zertifikat und Namen prüfen.
- `token` enthält das gemeinsame Geheimnis für den Port, erzeugt mit `openssl rand -hex 32`. Der Client sendet es als Bearer-Token über TLS. Es ist vom Datenbankschlüssel unabhängig.

Nach dem Start wartet der Dienst auf Port 5433. Nur die Bereitschaftsprobe `GET /bereit` braucht kein Token. `GET /plaetze` liefert die verpackten Schlüsselplätze oder bei einem leeren Volume HTTP 404. Nur dort akzeptiert `POST /initialisieren` 32 zufällige Bytes als Datenbankschlüssel gefolgt von den bereits verpackten Schlüsselplätzen (höchstens 8192 Bytes). Danach nimmt `POST /entsperren` genau die 32 Bytes an. Die Anfragen brauchen `Content-Length`. Beim Erfolg schließt der Port und Postgres startet.

Das Abbild wächst beim Entsperren mit dem Volume. Beim Einhängen merkt der Dienst die [Freigabe nach dem letzten Zugriff](https://manpages.debian.org/trixie/cryptsetup-bin/cryptsetup-close.8.en.html) vor. Ein harter Abbruch davor kann auf dem bisherigen Knoten ein offenes Mapping hinterlassen. Beim nächsten Start auf demselben Knoten schließt Haben es nur, wenn es genau zum Loop-Gerät des Abbilds gehört. Kann `dmsetup` nicht starten oder bricht die Prüfung ab, bleibt Postgres gestoppt.

In einer Wegwerf-VM mit Docker Compose, OpenSSL, curl und geladenem `dm_crypt` prüft der folgende Lauf den ersten Start, falsche Zugangsdaten, SIGKILL und das Wiederlesen einer bestätigten Buchung. Er verwendet ein eigenes Compose-Projekt und entfernt dessen Volume anschließend.

```sh
docker build -t haben-db:probe -f deploy/db/Containerfile deploy/db
deploy/tests/db-sperre.sh haben-db:probe
```
