#!/usr/bin/env bash
# Read-only sizing of PostgreSQL storage/WAL for Artem Carbon PITR planning.
# Run on the PRIMARY DATABASE host: sudo bash scripts/pitr-storage-preflight.sh
set -euo pipefail

if [[ $(id -u) -ne 0 ]]; then
  echo "Run as root with sudo; no files or database settings will be changed." >&2
  exit 1
fi
if ! id postgres >/dev/null 2>&1; then
  echo "postgres OS user not found on this host" >&2
  exit 1
fi

echo "=== Host and available disk ==="
hostname
df -h / /var/lib/postgresql 2>/dev/null | awk '!seen[$1]++'

echo "=== Local PostgreSQL state (no credentials shown) ==="
sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d postgres <<'SQL'
SELECT current_setting('server_version') AS postgres_version,
       current_setting('port') AS postgres_port,
       pg_is_in_recovery() AS is_replica,
       current_setting('wal_level') AS wal_level,
       current_setting('archive_mode') AS archive_mode,
       current_setting('archive_timeout') AS archive_timeout;
SELECT datname AS database_name,
       pg_size_pretty(pg_database_size(oid)) AS database_size
FROM pg_database
WHERE datallowconn AND NOT datistemplate
ORDER BY pg_database_size(oid) DESC;
SELECT wal_records,wal_fpi,wal_bytes,stats_reset
FROM pg_stat_wal;
SELECT archived_count,failed_count,last_archived_time,last_failed_time,stats_reset
FROM pg_stat_archiver;
SELECT pg_current_wal_lsn() AS current_wal_lsn
WHERE NOT pg_is_in_recovery();
SQL

echo "=== Existing WAL directory (disk usage only) ==="
PGDATA=$(sudo -u postgres psql -X -At -d postgres -c 'SHOW data_directory')
if [[ -n "$PGDATA" && -d "$PGDATA/pg_wal" ]]; then
  du -sh "$PGDATA/pg_wal"
fi

echo "=== Existing backup timer (read only) ==="
systemctl is-active artems-carbon-backup.timer || true
systemctl list-timers artems-carbon-backup.timer --no-pager || true

echo "Read-only audit complete. For WAL growth, repeat pg_stat_wal.wal_bytes after 24h and compare counters (accounting for stats_reset)."
