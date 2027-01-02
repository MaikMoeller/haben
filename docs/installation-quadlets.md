---
title: "Haben mit Podman Quadlets installieren"
description: >-
  Haben mit Podman Quadlets installieren: Dateien ablegen, Secrets anlegen, Konfiguration eintragen und die
  Dienste mit systemd starten.
---

# Podman Quadlets

Lies zuerst [Voraussetzungen](installation.md#voraussetzungen), [Image](installation.md#image) und [Öffentlich betreiben](installation.md#öffentlich-betreiben).

Warum Quadlets auf einem eigenen Server: [Welcher Weg passt?](installation.md#welcher-weg-passt)

## Dateien ablegen

```sh
RELEASE=$(curl -fsSL -o /dev/null -w '%{url_effective}' https://github.com/Speicherstadt/haben/releases/latest)
TAG=${RELEASE##*/}
RAW=https://raw.githubusercontent.com/Speicherstadt/haben/$TAG/deploy
mkdir -p ~/.config/containers/systemd ~/.config/systemd/user ~/.config/haben
for f in haben.network haben-db.volume haben-belege.volume haben-eric-log.volume haben-eric.volume haben-caddy.volume \
         haben-backups.volume haben-db.container haben-app.container haben-caddy.container haben-backup.container; do
  curl -fLo ~/.config/containers/systemd/$f "$RAW/quadlet/$f"
done
for f in haben-backup.timer haben-caddy.socket; do
  curl -fLo ~/.config/systemd/user/$f "$RAW/quadlet/$f"
done
curl -fLo ~/.config/haben/Caddyfile "$RAW/Caddyfile"
curl -fLo ~/.config/haben/haben.env "$RAW/haben.env.example"
touch ~/.config/haben/backup.env   # optional RESTIC_REPOSITORY, siehe Backup und Wiederherstellen
```

Zu `RESTIC_REPOSITORY` siehe [Repository auf einem zweiten System](installation-backup-ziel.md#repository-auf-einem-zweiten-system). Läuft bei dir schon ein Reverse Proxy, lies [Eigener Reverse Proxy](installation-reverse-proxy.md#eigener-reverse-proxy).

Die `.container`-, `.volume`- und `.network`-Dateien verarbeitet der Quadlet-Generator von Podman. `haben-backup.timer` und `haben-caddy.socket` sind gewöhnliche systemd-Units und gehören deshalb nach `~/.config/systemd/user/`. Der Timer startet `haben-backup.service`, den der Generator aus `haben-backup.container` erzeugt. Der Socket öffnet Port 80 und 443 für Caddy, damit Haben die Adressen der Besucher sieht. Er startet mit `haben-caddy` von selbst.

## Secrets anlegen

Zugangsdaten liegen nicht in `haben.env`, sondern als Podman Secrets. Die Quadlets reichen sie als Umgebungsvariablen in die Container.

```sh
DBPW="$(openssl rand -hex 24)"
printf '%s' "$DBPW" | podman secret create haben-db-password -
printf 'postgres://haben:%s@haben-db:5432/haben' "$DBPW" | podman secret create haben-migration-database-url -
APPPW="$(systemd-ask-password 'Passwort der App-Datenbankrolle haben_app')"
printf 'postgres://haben_app:%s@haben-db:5432/haben' "$APPPW" | podman secret create haben-database-url -
unset DBPW APPPW
openssl rand -base64 32 | tr -d '\n' | podman secret create haben-auth-secret -
openssl rand -base64 32 | tr -d '\n' | podman secret create haben-encryption-key -
openssl rand -base64 32 | tr -d '\n' | podman secret create haben-restic-password -
```

| Secret | Variable im Container | Inhalt |
| --- | --- | --- |
| `haben-db-password` | `POSTGRES_PASSWORD` (in `haben-db`) | Passwort des Datenbanknutzers `haben` |
| `haben-database-url` | `DATABASE_URL` | App-Verbindung als `haben_app`, eigenes Passwort |
| `haben-migration-database-url` | `MIGRATION_DATABASE_URL` | Eigentümerverbindung als `haben`, Passwort wie `haben-db-password` |
| `haben-auth-secret` | `BETTER_AUTH_SECRET` | Signiert die Sitzungen und verschlüsselt Authenticator-Schlüssel und Wiederherstellungscodes |
| `haben-encryption-key` | `HABEN_ENCRYPTION_KEY` | Schlüssel für ELSTER-Zertifikat und die API-Schlüssel für Lexware Office und sevDesk |
| `haben-restic-password` | `RESTIC_PASSWORD` (in `haben-backup`) | Verschlüsselt das Backup |
| `haben-storage-key` (optional) | `STORAGE_ENCRYPTION_KEY` | Verschlüsselt die Belegdateien, siehe [Belegdateien verschlüsseln](installation-konfiguration.md#belegdateien-verschlüsseln) |
| `haben-smtp` (optional) | `HABEN_MAIL_SMTP_PASSWORD_FILE` | Passwort für den [Versand der Instanz](installation-konfiguration.md#e-mail-zugang-der-instanz) |
| `haben-imap` (optional) | `HABEN_MAIL_IMAP_PASSWORD_FILE` | Passwort für das [Belegpostfach der Instanz](installation-konfiguration.md#e-mail-zugang-der-instanz) |
| `haben-system-smtp` (optional) | `HABEN_SYSTEM_SMTP_URL_FILE` | [Systemversand](installation-konfiguration.md#systemversand) für Prüfwert, Fristen und Test-Mail an den Inhaber. Dazu `HABEN_SYSTEM_MAIL_FROM` in `haben.env` setzen |
| `haben-anthropic-key` (optional) | `ANTHROPIC_API_KEY` | Für die KI-Auslesung, siehe [KI-Auslesung (Anthropic)](installation-ki.md#ki-auslesung-anthropic) |
| `haben-extraction-key` (optional) | `EXTRACTION_API_KEY` | Schlüssel eines eigenen KI-Dienstes, falls er einen verlangt, siehe [OpenAI-kompatible Schnittstelle](installation-ki.md#ki-auslesung-über-openai-kompatible-schnittstelle) |
| `haben-oidc-client-secret` (optional) | `OIDC_CLIENT_SECRET` | Clientsecret für den SSO-Modus, siehe [Single Sign-on](installation-sso.md) |
| `haben-enablebanking-key` (optional) | Datei `/run/secrets/enablebanking.pem` | Privater Schlüssel für den Kontoabruf, siehe [Kontoabruf](installation-bankabruf.md#kontoabruf-enable-banking) |

> [!IMPORTANT]
> Sichere die Secrets `haben-encryption-key`, `haben-auth-secret`, `haben-restic-password` und, falls angelegt, `haben-storage-key` getrennt vom Server im Passwortmanager, siehe [Backup und Wiederherstellen](installation-backup.md#backup-und-wiederherstellen). Die Werte liest du jeweils mit `podman secret inspect --showsecret <Secret-Name>` aus.

## Konfiguration

In `~/.config/haben/haben.env` stehen die Werte, die nicht geheim sind. Mindestens die Domain anpassen:

```sh
BETTER_AUTH_URL=https://haben.example.de
```

Im `Caddyfile` dieselbe Domain eintragen (Zeile `haben.example.de {` unter den globalen Optionen). Was es sonst einstellt (Weiterleitung an `haben-app:3000`, Sicherheits-Header, Upload-Grenze), steht in der oben heruntergeladenen Datei; `X-Frame-Options` bleibt dort `SAMEORIGIN`, nicht `DENY`, sonst bleiben die eingebetteten Vorschauen leer.

> [!NOTE]
> Leere Zeilen wie `ELSTER_HERSTELLER_ID=` gelten als nicht gesetzt. Trag die Hersteller-ID erst ein, wenn du sie hast; sie muss dann genau fünf Ziffern haben.

## Starten

In `haben-app.container` die vorbereitete Zeile `Secret=haben-migration-database-url,type=env,target=MIGRATION_DATABASE_URL` einkommentieren.

```sh
systemctl --user daemon-reload
systemctl --user start haben-db
podman exec -it haben-db createuser -U haben --login --no-superuser --no-createdb --no-createrole --pwprompt haben_app
# Zweimal dasselbe App-Passwort wie für haben-database-url eingeben; nur einmal anlegen.
systemctl --user start haben-app haben-caddy
systemctl --user enable --now haben-backup.timer
```

Die Container-Units starten über `[Install] WantedBy=default.target` beim nächsten Boot von selbst, sobald `daemon-reload` gelaufen ist. Logs liest du mit `journalctl --user -u haben-app` (bzw. `haben-db`, `haben-caddy`).

Caddy hältst du mit `systemctl --user stop haben-caddy.socket haben-caddy` an. Ohne den Socket im Befehl startet ihn der nächste Besucher wieder. Meldet der nächste Start „Address already in use“, zeigt `ss -ltnp`, wer Port 443 hält. Ist es `aardvark-dns`, der DNS-Dienst von Podman: `pkill aardvark-dns`, dann `systemctl --user start haben-caddy`. Das startet auch den DNS-Dienst wieder, bis dahin finden sich die Container nicht über ihre Namen.

Danach rufst du die Domain im Browser auf und legst das Konto an, siehe [Erste Schritte](einrichtung.md). Den Einrichtungscode dafür zeigt `journalctl --user -u haben-app`.
