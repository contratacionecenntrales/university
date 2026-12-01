#!/bin/sh
# Copia de seguridad diaria de PostgreSQL (plataforma, empresas, backend y n8n) con retención.
# Se ejecuta dentro del contenedor "backup". Restaurar: ver docs/DESPLIEGUE.md.
set -eu
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
INTERVAL="${BACKUP_INTERVAL_SECONDS:-86400}"
mkdir -p /backups
run() {
  ts=$(date -u +%Y%m%d-%H%M%S)
  for db in agency n8n; do
    if psql -h db -U agency -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1; then
      pg_dump -h db -U agency -Fc -f "/backups/$db-$ts.dump.tmp" "$db"
      mv "/backups/$db-$ts.dump.tmp" "/backups/$db-$ts.dump"
      echo "[backup] $db-$ts.dump ($(du -h "/backups/$db-$ts.dump" | cut -f1))"
    fi
  done
  find /backups -name '*.dump' -mtime +"$RETENTION_DAYS" -delete
}
if [ "${1:-}" = "once" ]; then run; exit 0; fi
until pg_isready -h db -U agency >/dev/null 2>&1; do sleep 2; done
while true; do run; sleep "$INTERVAL"; done
