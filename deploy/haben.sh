#!/bin/sh
# Befehle für Betreiber im Image, etwa: docker compose exec app haben status --json
# (Quelle: apps/web/src/server/modules/betrieb/cli.ts, gebündelt von scripts/container/laufzeit.ts)
# export ist ein eigenes Skript, weil das Modul betrieb die Jahresarchive nicht kennt
if [ "${1:-}" = export ]; then
  shift
  exec bun /app/apps/web/src/server/modules/archiv/vollexport-cli.ts "$@"
fi
exec bun /app/apps/web/.output/haben-cli.js "$@"
