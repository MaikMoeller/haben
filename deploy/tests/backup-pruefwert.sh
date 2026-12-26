#!/bin/bash
# Test-Restore gegen die Prüfwerte älterer Stände (#858), mit den laufenden Diensten db und backup aus dem CI-Job
# „backup“ (Projekt und Compose-Dateien aus dessen Umgebung). Erwartet ein Repository mit genau einem Stand von heute.
# Ältere Stände entstehen aus dessen pruefwert.txt mit einem früheren Datum; backup.sh behielte nur einen je Tag.
set -euo pipefail
stand=/var/lib/haben-backup/stand
backup() { docker compose exec -T backup "$@"; }
meldung() { docker compose exec -T db psql -U haben -d haben -Atc "SELECT ok || ' ' || message FROM backup_status WHERE kind = 'restore_check' ORDER BY id DESC LIMIT 1"; }
erwartet() {
  local ist
  ist="$(meldung)"
  grep -qF -- "$1" <<< "$ist" || { echo "Erwartet: $1" >&2; echo "Gemeldet: $ist" >&2; exit 1; }
}
# aelterer_stand <zeit> <inhalt von pruefwert.txt, leer ohne Datei>
aelterer_stand() {
  # shellcheck disable=SC2016 # die Shell im Container setzt $1 bis $3 ein
  backup bash -c 'set -eu; mkdir -p "$1"; echo alt > "$1/haben.sql.gz"; [ -z "$3" ] || printf "%s\n" "$3" > "$1/pruefwert.txt"
    restic backup -q --time "$2" --host "$BACKUP_HOST" --tag "$BACKUP_TAG" "$1"; rm -r "$1"' _ "$stand" "$1" "$2"
}

# Jeder neue Snapshot enthält die Datei
pruefwert="$(backup restic dump --host haben --tag haben latest "$stand/pruefwert.txt")"
[[ "$pruefwert" =~ ^Nr\.\ [0-9]+\ ·\ [0-9a-f]{64}$ ]] || { echo "Kein Prüfwert im neuen Stand: $pruefwert" >&2; exit 1; }

# Stände ohne Datei: kein Fehlschlag
aelterer_stand "2020-01-31 03:15:00" ""
backup restore-check.sh
erwartet "true "
erwartet "noch kein älterer Stand mit Prüfwert"

aelterer_stand "2020-02-29 03:15:00" "$pruefwert"
backup restore-check.sh
erwartet "und 1 älteren Stand seit 29.02.2020 (1 ohne Prüfwert)"

# Ein Stand mit anderem Hash zur selben Nummer: Test-Restore und Meldung in der App schlagen fehl
aelterer_stand "2020-03-31 03:15:00" "${pruefwert% *} $(printf '0%.0s' {1..64})"
if backup restore-check.sh; then echo "Der abweichende Stand fiel nicht auf." >&2; exit 1; fi
erwartet "false "
erwartet "passt nicht zu 1 von 2 älteren Ständen"
erwartet "vom 31.03.2020"

# Wie in der Anleitung nach einem eingespielten älteren Stand: anderer Tag, dann zählt er nicht mehr
kennung="$(backup restic snapshots --json --tag haben | jq -r '.[] | select(.time | startswith("2020-03-31")) | .short_id')"
backup restic tag --set haben-verworfen "$kennung"
backup restore-check.sh
erwartet "und 1 älteren Stand seit 29.02.2020 (1 ohne Prüfwert)"
test "$(backup restic snapshots --json --tag haben-verworfen | jq length)" = 1

# Repository als Nachweis sichern, Befehle aus der Anleitung: Die Kopie enthält jeden Stand mit allen Daten
kopie="$(mktemp -d)"
staende="$(backup sh -c 'ls /backups/snapshots')"
docker compose stop backup
docker compose cp backup:/backups "$kopie/haben-repository"
test "$(ls "$kopie/haben-repository/snapshots")" = "$staende"
docker compose run --rm --no-deps -T --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$kopie/haben-repository:/kopie:ro" \
  --entrypoint restic restore -r /kopie check --read-data --no-lock --no-cache
docker compose start backup
rm -rf "$kopie"
