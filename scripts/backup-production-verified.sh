#!/usr/bin/env bash
set -Eeuo pipefail

# PostgreSQL backup with actual scratch database restore verification.
# The dump contains customer PII: do NOT upload to GitHub or public webroot.
[[ "$(id -un)" == "postgres" ]] || { echo "Run as postgres." >&2; exit 1; }
DB_NAME="${BACKUP_DB_NAME:-artems_carbon}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/artems-carbon}"
[[ "$DB_NAME" == "artems_carbon" ]] || { echo "Unsupported database" >&2; exit 1; }
[[ "$BACKUP_DIR" == "/var/backups/artems-carbon" ]] || { echo "Unsupported backup location" >&2; exit 1; }
umask 077
mkdir -p -m 0700 "$BACKUP_DIR"
chmod 0700 "$BACKUP_DIR"
exec 9>"$BACKUP_DIR/.backup.lock"
if ! flock -n 9; then echo "Backup already running."; exit 0; fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$BACKUP_DIR/artems-carbon-$STAMP.dump"
PART="$BACKUP_DIR/.artems-carbon-$STAMP.partial"
VERIFY_DB="ac_verify_$(date -u +%Y%m%d%H%M%S)_$$"
created=0
cleanup(){
 if [[ "$created" == 1 ]]; then
   dropdb --if-exists "$VERIFY_DB" >/dev/null 2>&1 || \
     echo "WARNING: scratch database requires manual cleanup: $VERIFY_DB" >&2
 fi
 rm -f -- "$PART"
}
trap cleanup EXIT

[[ ! -e "$OUT" && ! -e "$PART" ]] || { echo "Filename collision" >&2; exit 1; }
echo "Creating confidential PostgreSQL backup..."
pg_dump --format=custom --no-owner --no-acl --dbname="$DB_NAME" --file="$PART"
pg_restore --list "$PART" >/dev/null

# A dump TOC listing is insufficient: restore all objects and data, fail on
# any error, and verify the expected number pool and mail/order tables.
createdb --template=template0 "$VERIFY_DB"
created=1
pg_restore --exit-on-error --no-owner --no-acl --dbname="$VERIFY_DB" "$PART"
verified="$(psql -X -A -t -v ON_ERROR_STOP=1 --dbname="$VERIFY_DB" -c \
 "SELECT CASE WHEN to_regclass('public.orders') IS NOT NULL AND
  to_regclass('public.lesson_number_pool') IS NOT NULL AND
  (SELECT COUNT(*) FROM public.lesson_number_pool)=9500 AND
  to_regclass('public.email_outbox') IS NOT NULL
  THEN 'OK' ELSE 'INVALID' END")"
[[ "$verified" == "OK" ]] || { echo "Restore verification failed" >&2; exit 1; }
dropdb --if-exists "$VERIFY_DB"
created=0

mv -- "$PART" "$OUT"
chmod 0600 "$OUT"
(
 cd "$BACKUP_DIR"
 sha256sum "$(basename "$OUT")" > "$(basename "$OUT").sha256"
 sha256sum -c "$(basename "$OUT").sha256" >/dev/null
)
chmod 0600 "$OUT.sha256"

# Keep a maximum of 72h of recent backups, pruning only our matching files.
find "$BACKUP_DIR" -maxdepth 1 -type f \
 -name 'artems-carbon-*.dump' -mmin +4320 ! -samefile "$OUT" -delete
find "$BACKUP_DIR" -maxdepth 1 -type f \
 -name 'artems-carbon-*.dump.sha256' -mmin +4320 -delete
echo "Backup and scratch restore verified; SHA256 recorded; retention 72h."
echo "Backup filename: $(basename "$OUT")"
echo "Size: $(du -h "$OUT" | awk '{print $1}')"
