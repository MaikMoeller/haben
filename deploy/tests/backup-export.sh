#!/bin/bash
# Eigenes Wegwerfprojekt mit den Images dieses Branches. Vorher beide Images bauen:
#   docker build -f Containerfile -t haben:ci .
#   docker build -f deploy/backup/Containerfile -t haben-backup:ci deploy/backup
set -euo pipefail
cd "${BASH_SOURCE[0]%/*}/../.."
export COMPOSE_PROJECT_NAME="haben-export-test-$$"
export DOMAIN=haben.test DB_PASSWORD=test_owner RESTIC_PASSWORD=test_backup
export AUTH_SECRET=test_geheimnis_mindestens_zweiunddreissig_zeichen ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
export DATABASE_URL=postgres://haben_app:test_app@db:5432/haben MIGRATION_DATABASE_URL=postgres://haben:test_owner@db:5432/haben
export RESTIC_REPOSITORY=/backups RESTORE_CHECK_DAYS=0 BACKUP_EXPORT=true STORAGE_ENCRYPTION_KEY=
projekt=$(mktemp -d)
cat > "$projekt/images.yml" <<'YAML'
services:
  app:
    image: ${HABEN_TEST_APP_IMAGE:-haben:ci}
  backup:
    image: ${HABEN_TEST_BACKUP_IMAGE:-haben-backup:ci}
YAML
compose=(docker compose --env-file /dev/null -f deploy/compose.yml -f "$projekt/images.yml")
if [ -n "${HABEN_TEST_SUBNET:-}" ]; then
  cat >> "$projekt/images.yml" <<'YAML'
networks:
  default:
    ipam:
      config:
        - subnet: ${HABEN_TEST_SUBNET}
YAML
fi
trap 'rm -rf "$projekt"' EXIT
if [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME")" ] \
  || [ -n "$(docker volume ls -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME")" ]; then
  echo "Das Wegwerfprojekt ist belegt." >&2
  exit 1
fi
aufraeumen() {
  ergebnis=$?
  if [ "$ergebnis" != 0 ]; then "${compose[@]}" logs --tail 80; fi
  "${compose[@]}" down -v
  rm -rf "$projekt"
}
trap aufraeumen EXIT
db() { "${compose[@]}" exec -T db psql -X -U haben -d haben -Atq -v ON_ERROR_STOP=1 -c "$1"; }
backup() { "${compose[@]}" exec -T backup "$@"; }
"${compose[@]}" up -d --wait db
printf 'test_app\ntest_app\n' | "${compose[@]}" exec -T db createuser -U haben --login --no-superuser --no-createdb --no-createrole --pwprompt haben_app
"${compose[@]}" up -d --wait --wait-timeout 180 app
"${compose[@]}" up -d backup
# Nur GET und die beiden Jahre sind auf dem Socket zulässig.
status() { backup curl -q --noproxy '*' --unix-socket /run/haben-export/privat/export.sock -s -o /dev/null -w '%{http_code}' -X "$1" "http://localhost/$2"; }
test "$(status GET 1900)" = 404
test "$(status POST "$(backup date +%Y)")" = 404
sha="$(backup sh -c 'printf beleg | sha256sum | cut -d" " -f1')"
"${compose[@]}" exec -T app sh -c "cd /var/lib/haben/belege && mkdir -p '${sha:0:2}' && printf beleg > '${sha:0:2}/$sha'"
db "insert into company (id, name) values (1, 'Testfirma') on conflict do nothing;
    insert into documents (sha256, filename, mime_type, size, net, tax, gross) values ('$sha', 'beleg.pdf', 'application/pdf', 5, 0, 0, 0)"
audit=$(db "select seq from audit_chain")
backup backup.sh
test "$audit" = "$(db 'select seq from audit_chain')"
snapshot=$(db "select snapshot from backup_status where kind='backup' and ok order by id desc limit 1")
test -n "$snapshot"
backup test ! -e /var/lib/haben-backup/stand
"${compose[@]}" exec -T -e BACKUP_EXPORT=false backup backup.sh
backup jq -e '.lastRun.ok and (.lastRun.message | contains("Jahresarchive") | not)' /var/lib/haben-backup/status.json
backup restic ls latest > "$projekt/pfade"
if grep -q '\.zip$' "$projekt/pfade"; then exit 1; fi
# Ein fehlender Beleg ergibt sonst ein gültiges ZIP mit FEHLER.txt. Der Dump muss trotzdem gelingen.
"${compose[@]}" exec -T app rm "/var/lib/haben/belege/${sha:0:2}/$sha"
backup backup.sh
backup jq -e '.lastRun.ok and (.lastRun.message | contains("Jahresarchive"))' /var/lib/haben-backup/status.json
backup restic ls latest > "$projekt/pfade"
grep -q '/haben.sql.gz$' "$projekt/pfade"
if grep -Eq '\.teil$|/Haben-'"$(backup date +%Y)"'\.zip$' "$projekt/pfade"; then exit 1; fi
# Die erste Sicherung ist auch ohne App und Datenbank lesbar.
"${compose[@]}" stop app db
backup bash -eu -s -- "$snapshot" <<'RESTORE'
umask 077
ziel=$(mktemp -d)
trap 'rm -rf "$ziel"' EXIT
restic restore "$1" --target "$ziel" --include '/var/lib/haben-backup/stand/Haben-*.zip'
cd "$ziel/var/lib/haben-backup/stand"
jahr=$(date +%Y)
for y in "$jahr" "$((jahr - 1))"; do
  test "$(stat -c %a "Haben-$y.zip")" = 600
  unzip -q "Haben-$y.zip" -d "$y"
  (cd "$y" && sha256sum --quiet -c pruefsummen.sha256 && test -s buchungen/journal.csv && test -s datev/EXTF_Buchungsstapel.csv)
done
test "$(cat "$jahr"/belege/*.pdf)" = beleg
RESTORE
