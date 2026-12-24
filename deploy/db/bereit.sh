#!/bin/sh
# Vor dem Entsperren antwortet der TLS-Port, danach Postgres. Im Übergang darf die Probe fehlschlagen.
pg_isready -q -U "${POSTGRES_USER:-postgres}" && exit 0
[ "${HABEN_DB_LOCK:-false}" = true ] || exit 1
printf 'GET /bereit HTTP/1.0\r\n\r\n' | timeout 3 openssl s_client -connect 127.0.0.1:5433 -quiet 2>/dev/null | grep -q '^HTTP/1\.[01] 200 '
