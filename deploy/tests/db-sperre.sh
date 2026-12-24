#!/usr/bin/env bash
# Nur in einer eigenen Linux-Test-VM. Der Container kann auf Loop- und Device-Mapper-Geräte zugreifen.
# tests/db-sperre.sh <lokales Image> mit einem frisch aus deploy/db gebauten Image.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
export DOMAIN=probe.invalid DB_PASSWORD
DB_PASSWORD=$(openssl rand -hex 24)
export DB_DM_MAJOR DB_UNLOCK_DIR
DB_DM_MAJOR=$(awk '$2 == "device-mapper" {print $1}' /proc/devices)
: "${DB_DM_MAJOR:?dm_crypt fehlt}"
export PROBE_IMAGE=${1:?Name des Testimages fehlt}
labor=$(mktemp -d /dev/shm/haben-db-XXXXXXXX)
DB_UNLOCK_DIR="$labor/tls"
mkdir "$DB_UNLOCK_DIR"
printf 'services:\n  db:\n    image: ${PROBE_IMAGE}\n    restart: "no"\n' > "$labor/test.yml"
projekt="haben-db-$(openssl rand -hex 8)"
compose() {
  docker compose -p "$projekt" --env-file /dev/null -f compose.yml -f compose.db-sperre.yml -f "$labor/test.yml" "$@"
}
aufraeumen() {
  if [ "$?" -ne 0 ]; then compose logs --tail 15 db; fi
  compose down -v
  rm -r "$labor"
}
trap aufraeumen EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=db' -addext 'subjectAltName=DNS:db' \
  -keyout "$DB_UNLOCK_DIR/tls.key" -out "$DB_UNLOCK_DIR/tls.crt" 2>/dev/null
openssl rand -hex 32 > "$DB_UNLOCK_DIR/token"
printf 'Authorization: Bearer %s\n' "$(cat "$DB_UNLOCK_DIR/token")" > "$labor/auth"
openssl rand 32 > "$labor/db-key"
openssl rand 32 > "$labor/falsch"
openssl rand 92 > "$labor/plaetze"
cat "$labor/db-key" "$labor/plaetze" > "$labor/init"

starten() {
  compose up --pull never --wait --wait-timeout 60 db
  ip=$(docker inspect -f '{{range.NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(compose ps -q db)")
  if compose exec -T db pg_isready -q -U haben; then echo "Postgres ist vorzeitig erreichbar."; exit 1; fi
}
anfrage() {
  local erwartet=$1 pfad=$2 status
  shift 2
  status=$(curl --silent --show-error --max-time 60 --noproxy '*' --cacert "$DB_UNLOCK_DIR/tls.crt" --resolve "db:5433:$ip" \
    -o "$labor/antwort" -w '%{http_code}' "https://db:5433/$pfad" "$@")
  if [ "$status" != "$erwartet" ]; then echo "$pfad lieferte $status statt $erwartet."; exit 1; fi
}
sql() {
  for _ in {1..60}; do
    if compose exec -T db pg_isready -h 127.0.0.1 -q -U haben; then
      compose exec -T db psql -U haben -v ON_ERROR_STOP=1 -Atc "$1"
      return
    fi
    sleep 1
  done
  echo "Postgres ist nach dem Entsperren nicht bereit." >&2
  return 1
}

starten
anfrage 403 plaetze
anfrage 404 plaetze -H "@$labor/auth"
anfrage 409 entsperren -H "@$labor/auth" --data-binary "@$labor/db-key"
anfrage 204 initialisieren -H "@$labor/auth" --data-binary "@$labor/init"
sql "create table probe as select 'Testbuchung' as wert"
compose kill -s SIGKILL db
starten
anfrage 200 plaetze -H "@$labor/auth"
cmp "$labor/plaetze" "$labor/antwort"
anfrage 409 initialisieren -H "@$labor/auth" --data-binary "@$labor/init"
anfrage 403 entsperren -H "@$labor/auth" --data-binary "@$labor/falsch"
anfrage 204 entsperren -H "@$labor/auth" --data-binary "@$labor/db-key"
test "$(sql 'select wert from probe')" = Testbuchung
echo "Datenbank nach SIGKILL gesperrt, Testbuchung nach dem Entsperren vorhanden."
