#!/bin/bash
# Neue Installation nach derselben Reihenfolge wie in der Anleitung: db, Rolle einmalig, app.
# Nur Testkennwörter; alle Ressourcen gehören zum ausdrücklich angegebenen Wegwerf-Projekt.
set -euo pipefail
cd "${BASH_SOURCE[0]%/*}/../.."
: "${COMPOSE_PROJECT_NAME:?Eigenes Wegwerf-COMPOSE_PROJECT_NAME fehlt}"
if [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME")" ] \
  || [ -n "$(docker volume ls -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME")" ]; then
  echo 'Das Testprojekt muss leer sein; vorhandene Container oder Volumes bleiben unberührt.' >&2
  exit 1
fi
export DOMAIN=haben.test DB_PASSWORD=rollentest_owner AUTH_SECRET=rollentest_geheimnis_mindestens_zweiunddreissig_zeichen
export ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= RESTIC_PASSWORD=rollentest_backup
export DATABASE_URL=postgres://haben_app:rollentest_app@db:5432/haben
export MIGRATION_DATABASE_URL=postgres://haben:rollentest_owner@db:5432/haben
compose=(docker compose -f deploy/compose.yml -f deploy/tests/rollen-compose.yml)
cleanup() {
  result=$?
  if [ "$result" != 0 ]; then "${compose[@]}" logs --tail 80; fi
  "${compose[@]}" down -v --remove-orphans
  if [ -n "${secrets:-}" ]; then rm -rf "$secrets"; fi
}
trap cleanup EXIT
check_health() {
  test "$("${compose[@]}" ps --format '{{.Health}}' app)" = healthy
  test "$(curl --max-time 5 -fsS "http://localhost:${HABEN_TEST_PORT:-3386}/api/health")" = '{"status":"pass"}'
}
"${compose[@]}" up -d --wait db
# createuser fragt zweimal nach dem neuen Passwort. Im Betrieb interaktiv, hier ausschließlich erfundene Werte.
printf 'rollentest_app\nrollentest_app\n' | "${compose[@]}" exec -T db createuser -U haben --login --no-superuser --no-createdb --no-createrole --pwprompt haben_app
HABEN_SETUP_CODE=rollentest_pdf "${compose[@]}" up -d --wait --wait-timeout 180 app
app=$("${compose[@]}" ps -q app)
check_health
sh deploy/tests/rollen-pruefen.sh "$app"
docker exec -i "$app" sh -c 'cat > /tmp/externe-module.ts && bun /tmp/externe-module.ts' < scripts/container/externe-module.ts
docker exec -i "$app" sh < scripts/container/pdf-werkzeuge.sh
tar -cf - scripts/container/pdf-upload.ts apps/web/src/server/modules/belege/test-text-pdf.ts \
  | docker exec -i "$app" sh -c 'cd /tmp && tar -xf - && bun scripts/container/pdf-upload.ts'
check_health
# Angriff: Im laufenden Image legt Bun unter /tmp keinen übersetzten Code ab, den der Server beim nächsten Start lüde
docker exec "$app" sh -c 'test ! -e /tmp/.cache/bun'
# Bestehende .env ohne zweite Adresse: unveränderter Start über den bisherigen Eigentümerzugang.
unset DATABASE_URL MIGRATION_DATABASE_URL
"${compose[@]}" up -d --wait --wait-timeout 180 --force-recreate app
check_health
# Mit dem PostgreSQL-Client von Bun: Pakete wie postgres sind im Image gebündelt, nicht in node_modules
docker exec "$("${compose[@]}" ps -q app)" bun -e '
const sql = new Bun.SQL(process.env.DATABASE_URL);
try { const [role] = await sql`select current_user as name`; if (role.name !== "haben") throw new Error("Legacy-Anmeldung geändert"); }
finally { await sql.close(); }
'
# Neue Installation mit allen Secrets als Dateien nach dem Beispiel „Secrets als Dateien“ in
# compose.override.example.yml, ohne einen Wert in .env: Die Eigentümerverbindung bekommt nur der Dienst migrate, in
# docker inspect steht kein Passwort. Neu, weil das Passwort aus POSTGRES_PASSWORD_FILE nur beim ersten Start wirkt.
"${compose[@]}" down -v --remove-orphans
secrets=$(mktemp -d)
printf 'postgres://haben_app:rollentest_app@db:5432/haben\n' > "$secrets/database-url"
printf 'postgres://haben:rollentest_owner@db:5432/haben\n' > "$secrets/migration-database-url"
printf 'rollentest_owner\n' > "$secrets/db-password"
printf '*:*:*:haben:rollentest_owner\n' > "$secrets/pgpass"
printf 'rollentest_geheimnis_mindestens_zweiunddreissig_zeichen\n' > "$secrets/auth-secret"
printf 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n' > "$secrets/encryption-key"
printf 'rollentest_backup\n' > "$secrets/restic-password"
# Die App liest als UID 1000, Datenbank und Backup als root; libpq liest pgpass nur ohne Rechte für andere
chmod 644 "$secrets"/*
chmod 600 "$secrets/pgpass"
sed -n '/^# Secrets als Dateien/,$p' deploy/compose.override.example.yml | sed -n '/^# secrets:/,$p' \
  | sed -E 's/^# ?//' | sed "s#\./secrets/#$secrets/#" > "$secrets/override.yml"
unset DB_PASSWORD AUTH_SECRET ENCRYPTION_KEY RESTIC_PASSWORD
compose+=(-f "$secrets/override.yml" -f deploy/tests/secrets-compose.yml)
"${compose[@]}" up -d --wait db
printf 'rollentest_app\nrollentest_app\n' | "${compose[@]}" exec -T db createuser -U haben --login --no-superuser --no-createdb --no-createrole --pwprompt haben_app
"${compose[@]}" up -d --wait --wait-timeout 180 app
"${compose[@]}" up -d --no-deps backup
check_health
test "$(docker inspect -f '{{.State.ExitCode}}' "$("${compose[@]}" ps -aq migrate)")" = 0
app=$("${compose[@]}" ps -q app)
docker exec "$app" sh -c 'test -z "$MIGRATION_DATABASE_URL" && test ! -e /run/secrets/migration-database-url'
docker exec "$app" bun -e '
const sql = new Bun.SQL((await Bun.file(process.env.DATABASE_URL_FILE).text()).trim());
try { const [role] = await sql`select current_user as name`; if (role.name !== "haben_app") throw new Error("App nicht als haben_app angemeldet"); }
finally { await sql.close(); }
'
# `! befehl` bräche mit set -e nie ab; grep ohne -q liest alles, sonst kann pipefail einen Treffer verdecken
for container in $("${compose[@]}" ps -aq); do
  if docker inspect "$container" | grep -E "rollentest_|AAAAAAAAAAAA" > /dev/null; then
    echo "Passwort in docker inspect von $container" >&2
    exit 1
  fi
done
test "$("${compose[@]}" exec -T backup psql -X -h db -d haben -Atc 'select current_user')" = haben
"${compose[@]}" stop db
health=$(curl --max-time 5 -sS -w '\n%{http_code}' "http://localhost:${HABEN_TEST_PORT:-3386}/api/health")
test "$health" = $'{"status":"fail","reason":"database"}\n503'
echo 'Neue Installation, Legacy-Start und Secrets als Dateien geprüft'
