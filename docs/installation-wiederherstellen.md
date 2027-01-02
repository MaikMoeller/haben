---
title: "Backup testen und Haben wiederherstellen"
description: >-
  Test-Restore, Vergleich prüfen, das Repository als Nachweis sichern, Haben wiederherstellen und auf einen
  anderen Server umziehen.
---

# Testen und Wiederherstellen

> [!IMPORTANT]
> Sichere diese Werte getrennt vom Server, zum Beispiel im Passwortmanager, und verwende sie beim Wiederherstellen unverändert:
>
> - `HABEN_ENCRYPTION_KEY` (Compose: `ENCRYPTION_KEY`, Quadlet-Secret: `haben-encryption-key`): Ohne ihn sind ELSTER-Zertifikat, PIN, Mail-Zugänge, Bankabruf, die Zugänge zu Zahlungsdienstleistern, Stores und Marktplätzen, die Schlüssel für Lexware Office und sevDesk und der in den Einstellungen hinterlegte Schlüssel der KI-Auslesung im Backup nicht lesbar; die Zugänge trägst du dann neu ein. Was dann gilt, steht für Banken über Enable Banking unter [Zustimmung](bank-verbinden.md#zustimmung), für Zahlungsdienstleister, Stores, Etsy und Amazon unter [Zugang nicht mehr lesbar](bank-verbindungen-api.md#zugang-nicht-mehr-lesbar).
> - `STORAGE_ENCRYPTION_KEY` (Quadlet-Secret: `haben-storage-key`), falls gesetzt ([Belegdateien verschlüsseln](installation-konfiguration.md#belegdateien-verschlüsseln)): Ohne ihn sind alle Belege verloren, auch im Backup. Nach einem Wechsel oder dem Ausschalten auch den bisherigen, solange es Backups von vorher gibt.
> - `BETTER_AUTH_SECRET` (Compose: `AUTH_SECRET`, Quadlet-Secret: `haben-auth-secret`): Ohne ihn sind Authenticator-Schlüssel und Wiederherstellungscodes nicht lesbar; die Passwort-Anmeldung mit aktiviertem Authenticator scheitert. Ein vorhandener Passkey bleibt nutzbar.
> - `RESTIC_PASSWORD` (Quadlet-Secret: `haben-restic-password`): Ohne dieses Passwort lässt sich das Backup nicht öffnen.

## Test-Restore

Alle `RESTORE_CHECK_DAYS` Tage (Standard 7, `0` schaltet es ab) macht der Backup-Container Folgendes:

- Er liest einen Teil der Daten im Repository (`restic check`, `RESTORE_CHECK_SUBSET`, Standard `5%`).
- Er spielt das neue Backup in eine Wegwerf-Datenbank ein und prüft darin Hash-Kette und Siegel wie **Kette prüfen**. Auch ein [erklärter Befund](buchhaltung-siegel.md#befund-erklären) lässt ihn scheitern.
- Er vergleicht darin den letzten Eintrag mit der laufenden Datenbank.
- Er vergleicht den [Prüfwert](buchhaltung-siegel.md) jedes älteren Stands mit der laufenden Datenbank. Dafür liegt in jedem Stand die Datei `pruefwert.txt` mit Nummer und Hash des letzten Eintrags; eingespielt wird der ältere Stand nicht. Fehlt die Datei in einem jüngeren Stand, obwohl ältere sie haben, schlägt der Test-Restore fehl.
- Er prüft zufällige Dateien gegen ihre Prüfsumme (`RESTORE_CHECK_FILES`, Standard 20). Verschlüsselte Belege entschlüsselt er dafür mit demselben `STORAGE_ENCRYPTION_KEY` wie die App ([Belegdateien verschlüsseln](installation-konfiguration.md#belegdateien-verschlüsseln)); eine Datei, die die App so nicht öffnen würde, lässt ihn scheitern.

`RESTORE_CHECK_SUBSET` und `RESTORE_CHECK_FILES` wirken nur bei den Quadlets in `backup.env`; `compose.yml` reicht sie nicht durch.

Das Ergebnis steht in der App und nennt, mit wie vielen älteren Ständen seit wann er verglichen hat. Stände von vor der Einführung der Datei zählt es als „ohne Prüfwert“.

Hat noch kein älterer Stand die Datei, etwa beim ersten Test-Restore direkt nach dem Update, steht dort statt der Anzahl „noch kein älterer Stand mit Prüfwert“. Der Vergleich beginnt dann mit dem nächsten Test-Restore.

Der Datenbankserver braucht dafür kurzzeitig Platz für eine zweite Kopie der Datenbank. Von Hand: `docker compose exec backup restore-check.sh` bzw. mit den Quadlets `podman run` wie unten unter Wiederherstellen, mit `restore-check.sh` statt `restore.sh latest`, `/belege` nur lesend und bei verschlüsselten Belegen `--secret haben-storage-key,type=env,target=STORAGE_ENCRYPTION_KEY`.

### Wenn der Vergleich abweicht

„Die laufende Hash-Kette passt nicht zu … älteren Ständen“ heißt: Das Änderungsprotokoll ist nicht mehr dasselbe wie damals. Dafür gibt es drei Gründe.

- **Du hast einen älteren Stand eingespielt,** etwa um ein Update zurückzunehmen. Die Stände, die zwischen ihm und dem Einspielen entstanden sind, enthalten Einträge, die es nicht mehr gibt. Gib ihnen einen anderen Tag, dann zählen sie beim Vergleich nicht mehr mit.
- **Im Repository liegen Stände einer anderen Installation,** etwa weil du Haben neu aufgesetzt hast oder zwei Instanzen dasselbe Repository mit demselben `BACKUP_HOST` nutzen. Gib den fremden Ständen einen anderen Tag. Laufen beide Instanzen weiter, braucht jede einen eigenen `BACKUP_HOST`.
- **Nichts davon trifft zu.** Dann wurden Einträge geändert oder gelöscht, und die älteren Stände sind der Nachweis. [Sichere zuerst das Repository](#repository-als-nachweis-sichern), sonst löscht das tägliche Aufräumen nach und nach die Stände der letzten zwei Wochen. Geh dann weiter vor wie unter [Wenn die Prüfung etwas findet](buchhaltung-siegel.md#wenn-die-prüfung-etwas-findet).

„Ohne Prüfwert, obwohl ältere Stände einen haben“ heißt: In den genannten Ständen fehlt die Datei `pruefwert.txt`. Das passiert, wenn du zwischendurch ein älteres Backup-Image benutzt hast oder die Hash-Kette beim Backup nicht lesbar war. Dann steht es im Log des Backup-Containers. Gib auch diesen Ständen einen anderen Tag. Ist der neueste dabei, mach zuerst ein neues Backup. Findest du keinen solchen Grund, behandle die Meldung wie eine Abweichung. Dasselbe gilt für „Dem Dump fehlt die Prüfung der Hash-Kette“.

So bekommen die verworfenen Stände einen anderen Tag, mit den Kennungen aus der Liste:

```sh
docker compose exec backup restic snapshots --tag haben
docker compose exec backup restic tag --set haben-verworfen <kennung> <kennung>
docker compose exec backup restore-check.sh
```

Mit den Quadlets nimmst du `podman run` wie unten unter Wiederherstellen und schreibst den Befehl ab `restic` statt `restore.sh latest`, in [Kubernetes](kubernetes.md) `kubectl -n haben exec deploy/haben -c backup -- restic …`.

Notiere, wann und warum du eingespielt hast. Das tägliche Aufräumen lässt Stände mit anderem Tag liegen. Sie haben jetzt neue Kennungen, `restic snapshots --tag haben-verworfen` zeigt sie. Brauchst du die Stände nicht mehr, löschst du sie mit `restic forget --prune <kennung>`.

### Repository als Nachweis sichern

Diese Befehle kopieren das Repository aus dem Volume unter `/backups`. Hast du auf ein [zweites System](installation-backup-ziel.md#repository-auf-einem-zweiten-system) umgestellt, liegt dort höchstens noch ein alter Stand. Halte das Backup dann genauso an, kopiere aber auf dem zweiten System das ganze Verzeichnis oder den Bucket.

Lass dir zuerst mit `restic snapshots` ohne `--tag` alle Stände zeigen, die letzte Zeile nennt ihre Anzahl. Halte dann das tägliche Backup an, nicht während eines laufenden Backups, und kopiere das ganze Repository.

Datum und Uhrzeit im Namen sorgen dafür, dass ein zweiter Versuch nicht in eine abgebrochene Kopie schreibt. Der letzte Befehl listet die Stände in der Kopie auf, je Stand eine Datei unter `snapshots`.

Mit Compose:

```sh
docker compose stop backup
kopie="haben-repository-$(date +%Y-%m-%d-%H%M%S)"
docker compose cp backup:/backups "$kopie"
ls "$kopie/snapshots"
```

Mit den Quadlets, `disable` hält das Backup auch über einen Neustart des Rechners an. Mit [automatischen Updates](installation-updates.md#automatische-updates-mit-quadlets) hältst du vorher genauso `podman-auto-update.timer` an, denn er startet das Backup mit.

```sh
systemctl --user disable --now haben-backup.timer
kopie="haben-repository-$(date +%Y-%m-%d-%H%M%S).tar"
podman volume export haben-backups --output "$kopie"
tar -tf "$kopie" | grep 'snapshots/.'
```

In Kubernetes läuft das Backup im Pod der App. `restore.enabled` stoppt beide und hängt das Repository in einem eigenen Pod ein, [mit Flux](kubernetes.md#mit-flux) setzt du es per Commit:

```sh
helm upgrade haben ./haben/deploy/helm -n haben -f werte.yaml --set restore.enabled=true
kubectl -n haben rollout status deploy/haben-restore
kopie="haben-repository-$(date +%Y-%m-%d-%H%M%S).tar"
kubectl -n haben exec deploy/haben-restore -- tar -C /backups -cf - . > "$kopie"
tar -tf "$kopie" | grep 'snapshots/.'
```

Vollständig ist die Kopie, wenn kein Befehl einen Fehler gemeldet hat und sie so viele Stände enthält, wie `restic snapshots` gezählt hat. Sonst lösch sie und kopiere noch einmal.

Bring die Kopie auf einen anderen Rechner oder Datenträger, an den der Server nicht herankommt. Sie ist verschlüsselt wie das Original, bewahre das `RESTIC_PASSWORD` von heute dazu auf.

Starte das Backup erst wieder, wenn die Kopie vollständig ist, denn der nächste Lauf räumt im Repository auf:

- **Compose:** `docker compose start backup`
- **Quadlets:** `systemctl --user enable --now haben-backup.timer`, mit automatischen Updates auch `podman-auto-update.timer`
- **Kubernetes:** `helm upgrade haben ./haben/deploy/helm -n haben -f werte.yaml`

## Wiederherstellen

`restore.sh` im Backup-Image ersetzt Datenbank und Belege vollständig durch einen Stand aus dem Backup. Es fragt vorher nach und macht nur bei `ja` weiter. Läuft die App noch oder scheitert das Einspielen, bricht es ab, ohne etwas zu ändern. Ebenso, wenn die Belege im Stand [verschlüsselt](installation-konfiguration.md#belegdateien-verschlüsseln) liegen, aber keine unter dem eingetragenen `STORAGE_ENCRYPTION_KEY`. Die Meldung nennt die Kennung ihres Schlüssels, den Ordner unter `enc/`. Die Kennung eines aufbewahrten Schlüssels zeigt `base64 -d <datei mit dem Schlüssel> | sha256sum | cut -c1-8`.

Mit Compose:

```sh
docker compose stop app
docker compose run --rm restore          # verfügbare Stände anzeigen
docker compose run --rm restore latest   # oder eine Snapshot-ID
docker compose up -d
```

Mit den Quadlets:

```sh
systemctl --user stop haben-app
podman run --rm -it --network haben --env-file ~/.config/haben/backup.env -e PGHOST=haben-db \
  --secret haben-db-password,type=env,target=PGPASSWORD \
  --secret haben-restic-password,type=env,target=RESTIC_PASSWORD \
  -v haben-belege:/belege -v haben-backups:/backups \
  docker.io/tristanteu/haben-backup:latest restore.sh latest   # ohne latest: Stände anzeigen
systemctl --user start haben-app
```

Liegt das Repository per SFTP auf einem anderen System, gehört `-v ~/.ssh:/root/.ssh:ro` dazu, bei einem rclone-Ziel `-v ~/haben/rclone.conf:/var/lib/haben-backup/rclone.conf:ro`. Bei verschlüsselten Belegen kommt `--secret haben-storage-key,type=env,target=STORAGE_ENCRYPTION_KEY` dazu.

Stammt der Stand aus der Zeit vor einem Wechsel von `STORAGE_ENCRYPTION_KEY`, liegen seine Belege unter dem damaligen Schlüssel. Trag ihn vor dem Einspielen ein, in der `.env` bzw. im Secret `haben-storage-key` wie beim Wechseln unter [Belegdateien verschlüsseln](installation-konfiguration.md#belegdateien-verschlüsseln).

`docker compose up -d` gibt App und Backup den geänderten Schlüssel, `start` würde die alten Container mit dem alten starten. Zum heutigen Schlüssel kommst du danach wie bei einem Wechsel.

Ein [geplanter Versand](rechnungen-versenden.md#später-senden), der im Stand noch offen ist, gilt nach dem Start wieder, auch wenn die E-Mail seither hinausging oder du ihn zurückgenommen hast. Starte Haben in dem Fall zuerst mit [`HABEN_SCHEDULER=off`](installation-konfiguration.md#umgebungsvariablen), nimm ihn am Beleg zurück und schalte die Hintergrundjobs danach wieder ein.

Danach meldest du dich an und prüfst Stichproben, etwa die letzte Rechnung, den letzten Beleg und die Bankumsätze. War es nicht der neueste Stand, gibst du den jüngeren einen [anderen Tag](#wenn-der-vergleich-abweicht), sonst schlägt der nächste Test-Restore fehl.

Auf einem frischen System:

1. Haben wie bei der [Installation](installation.md) einrichten, mit denselben Werten für `HABEN_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`, `STORAGE_ENCRYPTION_KEY` (falls gesetzt), das Passwort des Backups und `RESTIC_REPOSITORY`.
2. Nur die Datenbank starten (`docker compose up -d db` bzw. `systemctl --user start haben-db`).
3. Die App-Rolle aus [Getrennte Datenbankrollen](installation-konfiguration.md#getrennte-datenbankrollen) anlegen; der Dump enthält keine Rollen. Ihr Passwort darf neu sein, wenn `DATABASE_URL` dazu passt.
4. Den Stand wie oben wiederherstellen und die App starten.

Probiere die Wiederherstellung einmal aus, bevor du dich auf das Backup verlässt.

## Auf einen anderen Server umziehen

Ein Umzug ist ein Backup auf dem alten und ein Wiederherstellen auf dem neuen System.

1. **Anmeldung mit Passwort zulassen.** Nur wenn sich die Adresse ändert: Ist **Nur mit Passkey anmelden** eingeschaltet, lass auf dem alten System unter **Einstellungen › Sicherheit › Passkeys** mit **Passwort wieder zulassen** die Anmeldung mit Passwort wieder zu. Das gilt je Zugang, auch für die Steuerberatung.

    Passkeys sind an die Adresse gebunden und gehen an der neuen nicht mehr ([Passkeys nach einem Domainwechsel](installation-probleme.md#passkeys-und-domain)).
2. **Prüfwert notieren.** Unter **Einstellungen › Prüfung und Betrieb › Änderungsprotokoll prüfen** steht der aktuelle Prüfwert. Notiere ihn ganz, mit Nummer.
3. **App stoppen, letztes Backup.** Stoppe danach die App (`docker compose stop app` bzw. `systemctl --user stop haben-app`) und mach ein letztes Backup (`docker compose exec backup backup.sh` bzw. `systemctl --user start haben-backup`). Solange die App läuft, holt sie weiter Bankumsätze und Post von ELSTER ab und schreibt wiederkehrende Rechnungen. Das fehlte sonst im Backup.
4. **Wiederherstellen.** Auf dem neuen System Haben einrichten und das Backup einspielen, wie unter [Wiederherstellen](#wiederherstellen) für ein frisches System beschrieben, mit denselben Schlüsseln.
5. **Anmelden.** An derselben Adresse meldest du dich an wie bisher. An einer neuen Adresse meldest du dich mit E-Mail und Passwort an, legst neue Passkeys an und entfernst die alten. Mit [Single Sign-on](installation-sso.md#haben-konfigurieren) übernimmst du dessen Einstellungen und trägst beim Anmeldedienst die neue Adresse ein.
6. **Prüfen.** „Kette prüfen“ zeigt, dass Festschreibungen, Änderungsprotokoll und Siegel zusammenpassen. Füge dann den notierten Prüfwert in das Feld **Prüfwert aus Mail oder Jahresarchiv** ein und klicke **Vergleichen**. Stimmt er, enthält das Backup den notierten Stand und ist kein älteres ([Hash-Kette und Siegel](buchhaltung-siegel.md)).

Die App auf dem alten System bleibt gestoppt, sonst arbeiten zwei Instanzen nebeneinander. Du löschst das alte System erst, wenn die Prüfung stimmt.
