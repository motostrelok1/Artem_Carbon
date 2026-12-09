#!/usr/bin/env bash
set -Eeuo pipefail

# Full ARTEMS CARBON deployment: static public website + admin + API.
# Keeps the existing PostgreSQL data and server/.env secrets.
[[ "$EUID" -eq 0 ]] || { echo "Run with sudo." >&2; exit 1; }

APP_ROOT="/opt/artems-carbon"
REPO_DIR="$APP_ROOT/repo"
SERVER_DIR="$APP_ROOT/server"
SITE_DIR="$APP_ROOT/site"
ENV_FILE="$SERVER_DIR/.env"
REPO_URL="https://github.com/motostrelok1/Artem_Carbon.git"
BRANCH="main"

systemctl is-active --quiet postgresql || { echo "PostgreSQL must be active first." >&2; exit 1; }
command -v nginx >/dev/null || { echo "Nginx is not installed." >&2; exit 1; }
command -v rsync >/dev/null || { echo "rsync is required." >&2; exit 1; }

install -d -o artems-carbon -g artems-carbon -m 0750 "$APP_ROOT"
# Nginx (www-data) must traverse APP_ROOT to read the public static site,
# but must not be able to list the application root.
chmod 0711 "$APP_ROOT"
# Store the paid lesson outside public Nginx root. Deployment never overwrites media.
install -d -o root -g artems-carbon -m 0750 "$APP_ROOT/private-media"
if [[ -d "$REPO_DIR/.git" ]]; then
  git -c safe.directory="$REPO_DIR" -C "$REPO_DIR" fetch --depth=1 origin "$BRANCH"
  git -c safe.directory="$REPO_DIR" -C "$REPO_DIR" checkout -f FETCH_HEAD
else
  [[ ! -e "$REPO_DIR" ]] || { echo "$REPO_DIR exists but is not a Git repository; refusing to overwrite." >&2; exit 1; }
  git clone --depth=1 --branch "$BRANCH" "$REPO_URL" "$REPO_DIR"
fi

[[ -f "$REPO_DIR/index.html" && -f "$REPO_DIR/styles.css" && -f "$REPO_DIR/script.js" ]] || {
  echo "Public website files are missing from repository root." >&2; exit 1;
}
[[ -f "$REPO_DIR/admin/index.html" && -f "$REPO_DIR/server/src/app.js" ]] || {
  echo "Admin or API source is missing." >&2; exit 1;
}
[[ -f "$ENV_FILE" ]] || {
  echo "Missing $ENV_FILE. Prepare PostgreSQL and configure secrets first; no blank env will be created." >&2; exit 1;
}

# Copy the whole static website (including product photos, video assets and music).
install -d -o root -g www-data -m 0755 "$SITE_DIR"
rsync -a --delete \
  --exclude='.git/' --exclude='.github/' --exclude='server/' \
  --exclude='scripts/' --exclude='docs/' --exclude='README.md' \
  --exclude='CNAME' --exclude='.nojekyll' \
  "$REPO_DIR/" "$SITE_DIR/"
chown -R root:www-data "$SITE_DIR"
find "$SITE_DIR" -type d -exec chmod 0755 {} +
find "$SITE_DIR" -type f -exec chmod 0644 {} +

# Deploy API source without overwriting .env or its backup.
if [[ -e "$ENV_FILE" ]]; then cp -a "$ENV_FILE" "$ENV_FILE.deploy-backup.$(date -u +%Y%m%dT%H%M%SZ)"; fi
install -d -o artems-carbon -g artems-carbon -m 0750 "$SERVER_DIR"
rsync -a --delete --exclude='.env' --exclude='.env.deploy-backup*' "$REPO_DIR/server/" "$SERVER_DIR/"
chown -R artems-carbon:artems-carbon "$SERVER_DIR"
chmod 0750 "$SERVER_DIR"
chmod 0600 "$ENV_FILE"

# Change only public origins; preserve DB credentials, admin hash, payment and SMTP secrets.
python3 - "$ENV_FILE" <<'PY'
import os,sys,tempfile
p=sys.argv[1]
with open(p,encoding='utf-8') as f: lines=f.read().splitlines()
updates={'PUBLIC_SITE_URL':'https://artemcarbon.ru','PUBLIC_BASE_PATH':'/','API_PUBLIC_URL':'https://api.artemcarbon.ru'}
seen=set(); out=[]
for line in lines:
    key=line.split('=',1)[0] if '=' in line else ''
    if key in updates:
        if key not in seen: out.append(key+'='+updates[key]); seen.add(key)
    else: out.append(line)
for key,value in updates.items():
    if key not in seen: out.append(key+'='+value)
fd,tmp=tempfile.mkstemp(dir=os.path.dirname(p),prefix='.env.')
with os.fdopen(fd,'w',encoding='utf-8') as f: f.write('\n'.join(out)+'\n')
os.chmod(tmp,0o600); os.replace(tmp,p)
PY
chown artems-carbon:artems-carbon "$ENV_FILE"

# One small, idempotent schema update for the guarded 10 RUB promo.
# Run as postgres because prior schema was installed by the DB administrator.
# The migration changes a CHECK constraint only; no orders or numbers are altered.
if [[ -f "$SERVER_DIR/sql/008_fiscal_promo.sql" ]]; then
  # Root opens the SQL file first: postgres cannot traverse the private server/ directory.
  runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d artems_carbon < "$SERVER_DIR/sql/008_fiscal_promo.sql"
  echo "One-time fiscal promo SKU schema verified."
fi

# Save bank checkout links for new test orders; existing bank links cannot be reconstructed.
if [[ -f "$SERVER_DIR/sql/009_smoke_payment_url.sql" ]]; then
  runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d artems_carbon < "$SERVER_DIR/sql/009_smoke_payment_url.sql"
  echo "Fiscal smoke payment link schema verified."
fi

# Idempotent audit schema for T-Bank /Init recovery by OrderId.
if [[ -f "$SERVER_DIR/sql/010_init_recovery_audit.sql" ]]; then
  runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d artems_carbon < "$SERVER_DIR/sql/010_init_recovery_audit.sql"
  echo "Lost Init payment recovery audit schema verified."
fi

# Record current public offer acceptance and policy version before checkout.
if [[ -f "$SERVER_DIR/sql/011_offer_acceptance.sql" ]]; then
  runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d artems_carbon < "$SERVER_DIR/sql/011_offer_acceptance.sql"
  echo "Buyer offer acceptance schema verified."
fi

runuser -u artems-carbon -- bash -lc "cd '$SERVER_DIR' && npm install --omit=dev"
runuser -u artems-carbon -- bash -lc "cd '$SERVER_DIR' && npm test"

cat > /etc/systemd/system/artems-carbon.service <<'UNIT'
[Unit]
Description=ARTEMS CARBON API
After=network.target postgresql.service
Wants=postgresql.service

[Service]
Type=simple
User=artems-carbon
Group=artems-carbon
WorkingDirectory=/opt/artems-carbon/server
EnvironmentFile=/opt/artems-carbon/server/.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/node /opt/artems-carbon/server/src/app.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/artems-carbon/server
UMask=0077

[Install]
WantedBy=multi-user.target
UNIT

# Preserve the already-issued Let's Encrypt certificate on every deployment.
CERT_DIR="/etc/letsencrypt/live/artemcarbon.ru"
[[ -s "$CERT_DIR/fullchain.pem" && -s "$CERT_DIR/privkey.pem" ]] || {
  echo "Existing Let's Encrypt certificate is missing; refusing to install HTTPS config." >&2
  exit 1
}
install -d -o root -g root -m 0755 /var/www/letsencrypt

# Stage the http-context rate-limit zones from the tracked repository.
# The nginx.conf on Ubuntu includes /etc/nginx/conf.d/*.conf inside http {}.
# Safe rollout: dry-run rules never reject clients due to request/connection limits.
ANTI_DDOS_SOURCE="$REPO_DIR/config/nginx/artemcarbon-antiflood.conf"
LOGROTATE_SOURCE="$REPO_DIR/config/logrotate/artemcarbon-antiflood"
ANTI_DDOS_TARGET="/etc/nginx/conf.d/artemcarbon-antiflood.conf"
LOGROTATE_TARGET="/etc/logrotate.d/artemcarbon-antiflood"
VHOST_TARGET="/etc/nginx/sites-available/artemcarbon.ru"
[[ -s "$ANTI_DDOS_SOURCE" && -s "$LOGROTATE_SOURCE" ]] || {
  echo "Anti-flood config is missing from the repository." >&2; exit 1;
}
if ! nginx -T 2>&1 | grep -F '/etc/nginx/conf.d/' >/dev/null; then
  echo "Nginx does not appear to load /etc/nginx/conf.d; refusing unsafe deployment." >&2
  exit 1
fi

NGINX_PREVIOUS="$(mktemp -d /tmp/artemcarbon-nginx.XXXXXXXX)"
for target in "$ANTI_DDOS_TARGET" "$LOGROTATE_TARGET" "$VHOST_TARGET"; do
  base="$(basename "$target")"
  if [[ -f "$target" ]]; then
    cp -p "$target" "$NGINX_PREVIOUS/$base"
  fi
done
restore_nginx_config() {
  for target in "$ANTI_DDOS_TARGET" "$LOGROTATE_TARGET" "$VHOST_TARGET"; do
    base="$(basename "$target")"
    if [[ -f "$NGINX_PREVIOUS/$base" ]]; then
      cp -p "$NGINX_PREVIOUS/$base" "$target"
    else
      rm -f "$target"
    fi
  done
  nginx -t && systemctl reload nginx || true
}
install -o root -g root -m 0644 "$ANTI_DDOS_SOURCE" "$ANTI_DDOS_TARGET"
install -o root -g root -m 0644 "$LOGROTATE_SOURCE" "$LOGROTATE_TARGET"


cat > /etc/nginx/sites-available/artemcarbon.ru <<'NGINX'
# HTTP: allow ACME HTTP-01 challenges and redirect all other traffic to HTTPS.
server {
    listen 80;
    listen [::]:80;
    server_name artemcarbon.ru www.artemcarbon.ru api.artemcarbon.ru;
    server_tokens off;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type text/plain;
        try_files $uri =404;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

# Public website.
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name artemcarbon.ru;
    root /opt/artems-carbon/site;
    index index.html;
    server_tokens off;
    client_max_body_size 20m;

    ssl_certificate /etc/letsencrypt/live/artemcarbon.ru/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/artemcarbon.ru/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;

    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;
    add_header X-Frame-Options SAMEORIGIN always;

    location = /health {
        proxy_pass http://127.0.0.1:3002/health;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
    # Active request-rate protection; connection limits remain observation-only.
    # Admin login uses a separate, stricter zone from general API traffic.
    # The payment webhook is not rate-limited here: signed bank retries must work.
    location = /api/admin/login {
        limit_req zone=ac_admin_login burst=3;
        limit_req_dry_run off;
        limit_conn ac_api_connections 20;
        limit_conn_dry_run on;
        limit_req_status 429;
        limit_conn_status 429;
        client_max_body_size 128k;
        access_log /var/log/nginx/artemcarbon-antiflood.log ac_antiflood;
        proxy_pass http://127.0.0.1:3002;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
    location = /api/payments/tbank/notification {
        # Preserve notification retries; webhook signature is verified by the API.
        client_max_body_size 128k;
        access_log /var/log/nginx/artemcarbon-antiflood.log ac_antiflood;
        proxy_pass http://127.0.0.1:3002;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
    # Operational pause 2026-12-09: do not issue new T-Bank /Init calls.
    # Preserve the signed webhook route and existing payment/email processing.
    location = /api/orders {
        default_type application/json;
        add_header Cache-Control "no-store" always;
        return 403 '{"error":"Продажи временно приостановлены"}';
    }
    location ^~ /api/ {
        limit_req zone=ac_api burst=20;
        limit_req_dry_run off;
        limit_conn ac_api_connections 20;
        limit_conn_dry_run on;
        limit_req_status 429;
        limit_conn_status 429;
        client_max_body_size 128k;
        access_log /var/log/nginx/artemcarbon-antiflood.log ac_antiflood;
        proxy_pass http://127.0.0.1:3002;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
    location / {
        try_files $uri $uri/ =404;
    }
}

# www is covered by the same certificate and redirects to the canonical host.
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name www.artemcarbon.ru;

    ssl_certificate /etc/letsencrypt/live/artemcarbon.ru/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/artemcarbon.ru/privkey.pem;
    return 301 https://artemcarbon.ru$request_uri;
}

# API: separate hostname, same certificate.
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name api.artemcarbon.ru;
    server_tokens off;
    client_max_body_size 1m;

    ssl_certificate /etc/letsencrypt/live/artemcarbon.ru/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/artemcarbon.ru/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;

    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;
    add_header X-Frame-Options DENY always;

    location = /health {
        proxy_pass http://127.0.0.1:3002/health;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
    # Active request-rate protection; connection limits remain observation-only.
    # Admin login uses a separate, stricter zone from general API traffic.
    # The payment webhook is not rate-limited here: signed bank retries must work.
    location = /api/admin/login {
        limit_req zone=ac_admin_login burst=3;
        limit_req_dry_run off;
        limit_conn ac_api_connections 20;
        limit_conn_dry_run on;
        limit_req_status 429;
        limit_conn_status 429;
        client_max_body_size 128k;
        access_log /var/log/nginx/artemcarbon-antiflood.log ac_antiflood;
        proxy_pass http://127.0.0.1:3002;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
    location = /api/payments/tbank/notification {
        # Preserve notification retries; webhook signature is verified by the API.
        client_max_body_size 128k;
        access_log /var/log/nginx/artemcarbon-antiflood.log ac_antiflood;
        proxy_pass http://127.0.0.1:3002;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
    # Operational pause 2026-12-09: do not issue new T-Bank /Init calls.
    # Preserve the signed webhook route and existing payment/email processing.
    location = /api/orders {
        default_type application/json;
        add_header Cache-Control "no-store" always;
        return 403 '{"error":"Продажи временно приостановлены"}';
    }
    location ^~ /api/ {
        limit_req zone=ac_api burst=20;
        limit_req_dry_run off;
        limit_conn ac_api_connections 20;
        limit_conn_dry_run on;
        limit_req_status 429;
        limit_conn_status 429;
        client_max_body_size 128k;
        access_log /var/log/nginx/artemcarbon-antiflood.log ac_antiflood;
        proxy_pass http://127.0.0.1:3002;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
    location / { return 404; }
}
NGINX

# The API hostname is defined above in the consolidated vhost. Disable only
# the duplicate symlink; retain the available file for rollback/reference.
if [[ -L /etc/nginx/sites-enabled/api.artemcarbon.ru ]]; then
  rm -f /etc/nginx/sites-enabled/api.artemcarbon.ru
fi
ln -sfn /etc/nginx/sites-available/artemcarbon.ru /etc/nginx/sites-enabled/artemcarbon.ru

if ! nginx -t; then
  echo "Nginx configuration validation failed. Restoring previous config." >&2
  restore_nginx_config
  rm -rf "$NGINX_PREVIOUS"
  exit 1
fi
if ! systemctl reload nginx; then
  echo "Nginx reload failed. Restoring previous config." >&2
  restore_nginx_config
  rm -rf "$NGINX_PREVIOUS"
  exit 1
fi
rm -rf "$NGINX_PREVIOUS"
systemctl daemon-reload
systemctl enable artems-carbon
systemctl restart artems-carbon
sleep 2
systemctl is-active --quiet artems-carbon || { journalctl -u artems-carbon -n 60 --no-pager; exit 1; }
curl -fsS http://127.0.0.1:3002/health
echo
test -s "$SITE_DIR/index.html"
test -s "$SITE_DIR/admin/index.html"
curl -fsS https://artemcarbon.ru/ >/dev/null
curl -fsS https://api.artemcarbon.ru/health
echo

# Monitoring is read-only. This enables the timer without altering firewall,
# Fail2ban or payment routes. Notification credentials are configured separately
# in root-owned /etc/artemcarbon-monitor.env (never stored in Git).
MONITOR_SOURCE="$REPO_DIR/scripts/monitoring/check.py"
MONITOR_SERVICE_SOURCE="$REPO_DIR/config/systemd/artemcarbon-monitor.service"
MONITOR_TIMER_SOURCE="$REPO_DIR/config/systemd/artemcarbon-monitor.timer"
[[ -s "$MONITOR_SOURCE" && -s "$MONITOR_SERVICE_SOURCE" && -s "$MONITOR_TIMER_SOURCE" ]] || {
  echo "Monitoring deployment assets are missing." >&2; exit 1;
}
python3 -m py_compile "$MONITOR_SOURCE"
install -d -o root -g root -m 0755 /usr/local/libexec/artemcarbon-monitor
install -o root -g root -m 0644 "$MONITOR_SOURCE" /usr/local/libexec/artemcarbon-monitor/check.py
install -o root -g root -m 0644 "$MONITOR_SERVICE_SOURCE" /etc/systemd/system/artemcarbon-monitor.service
install -o root -g root -m 0644 "$MONITOR_TIMER_SOURCE" /etc/systemd/system/artemcarbon-monitor.timer
systemctl daemon-reload
systemctl enable --now artemcarbon-monitor.timer
systemctl restart artemcarbon-monitor.timer
systemctl is-active --quiet artemcarbon-monitor.timer || {
  echo "Monitoring timer failed to start." >&2; exit 1;
}
echo "Artem Carbon monitoring timer enabled (every 5 minutes). Email/Telegram credentials require root-owned /etc/artemcarbon-monitor.env."
# Buyer email outbox: timer is safe to install while EMAIL_ENABLED=false.
# Send one queued email per run only after the operator explicitly enables buyer email.
MAIL_SERVICE_SOURCE="$REPO_DIR/config/systemd/artems-carbon-mail.service"
MAIL_TIMER_SOURCE="$REPO_DIR/config/systemd/artems-carbon-mail.timer"
[[ -s "$MAIL_SERVICE_SOURCE" && -s "$MAIL_TIMER_SOURCE" ]] || {
  echo "Buyer email unit files are missing." >&2; exit 1;
}
install -o root -g root -m 0644 "$MAIL_SERVICE_SOURCE" /etc/systemd/system/artems-carbon-mail.service
install -o root -g root -m 0644 "$MAIL_TIMER_SOURCE" /etc/systemd/system/artems-carbon-mail.timer
systemctl daemon-reload
systemctl enable --now artems-carbon-mail.timer
systemctl restart artems-carbon-mail.timer
systemctl is-active --quiet artems-carbon-mail.timer || {
  echo "Buyer email timer failed to start." >&2; exit 1;
}
echo "Buyer email timer installed (one queued email per minute; EMAIL_ENABLED controls sending)."

# Scheduled bank reconciliation is safely skipped until both payment and
# reconciliation flags are explicitly enabled. In particular, the timer does
# NOT release numbers on elapsed TTL without bank-confirmed final cancellation.
RECONCILE_SERVICE_SOURCE="$REPO_DIR/config/systemd/artems-carbon-reconcile.service"
RECONCILE_TIMER_SOURCE="$REPO_DIR/config/systemd/artems-carbon-reconcile.timer"
[[ -s "$RECONCILE_SERVICE_SOURCE" && -s "$RECONCILE_TIMER_SOURCE" ]] || {
  echo "Reservation reconciliation unit files are missing." >&2; exit 1;
}
install -o root -g root -m 0644 "$RECONCILE_SERVICE_SOURCE" /etc/systemd/system/artems-carbon-reconcile.service
install -o root -g root -m 0644 "$RECONCILE_TIMER_SOURCE" /etc/systemd/system/artems-carbon-reconcile.timer
systemctl daemon-reload
systemctl enable --now artems-carbon-reconcile.timer
systemctl restart artems-carbon-reconcile.timer
systemctl is-active --quiet artems-carbon-reconcile.timer || {
  echo "Reservation reconciliation timer failed to start." >&2; exit 1;
}
echo "Reservation reconciliation timer installed; guarded by PAYMENTS_ENABLED and RECONCILIATION_ENABLED."
# CheckOrder-based recovery for lost Init response: installed but disabled by
# default. Its service runs ONLY if PAYMENTS_ENABLED and INIT_RECOVERY_ENABLED
# are explicitly true in the private VDS .env.
INIT_RECOVERY_SOURCE="$REPO_DIR/config/systemd/artems-carbon-init-recovery.service"
INIT_RECOVERY_TIMER_SOURCE="$REPO_DIR/config/systemd/artems-carbon-init-recovery.timer"
[[ -s "$INIT_RECOVERY_SOURCE" && -s "$INIT_RECOVERY_TIMER_SOURCE" ]] || {
  echo "Init recovery service files are missing." >&2; exit 1;
}
install -o root -g root -m 0644 "$INIT_RECOVERY_SOURCE" /etc/systemd/system/artems-carbon-init-recovery.service
install -o root -g root -m 0644 "$INIT_RECOVERY_TIMER_SOURCE" /etc/systemd/system/artems-carbon-init-recovery.timer
systemctl daemon-reload
systemctl enable --now artems-carbon-init-recovery.timer
systemctl restart artems-carbon-init-recovery.timer
systemctl is-active --quiet artems-carbon-init-recovery.timer || {
  echo "Init recovery timer failed to start." >&2; exit 1;
}
echo "Init recovery timer installed, gated by payments and INIT_RECOVERY_ENABLED."


# Daily, read-only PostgreSQL backup with full scratch restore before marking
# successful. Confined to postgres and protected from web access; 72h retention.
BACKUP_SOURCE="$REPO_DIR/scripts/backup-production-verified.sh"
BACKUP_SERVICE="$REPO_DIR/config/systemd/artems-carbon-backup.service"
BACKUP_TIMER="$REPO_DIR/config/systemd/artems-carbon-backup.timer"
[[ -s "$BACKUP_SOURCE" && -s "$BACKUP_SERVICE" && -s "$BACKUP_TIMER" ]] || {
  echo "Verified backup service files missing." >&2; exit 1;
}
bash -n "$BACKUP_SOURCE"
install -d -o root -g root -m 0755 /usr/local/libexec/artems-carbon
install -o root -g postgres -m 0750 "$BACKUP_SOURCE" /usr/local/libexec/artems-carbon/backup-production-verified.sh
install -d -o postgres -g postgres -m 0700 /var/backups/artems-carbon
install -o root -g root -m 0644 "$BACKUP_SERVICE" /etc/systemd/system/artems-carbon-backup.service
install -o root -g root -m 0644 "$BACKUP_TIMER" /etc/systemd/system/artems-carbon-backup.timer
systemctl daemon-reload
systemctl enable --now artems-carbon-backup.timer
systemctl restart artems-carbon-backup.timer
systemctl is-active --quiet artems-carbon-backup.timer || {
  echo "Backup timer failed to start" >&2; exit 1;
}
BACKUP_BOOTSTRAP_MARKER="$APP_ROOT/.verified-backup-bootstrap-20261203-attempted"
if [[ ! -e "$BACKUP_BOOTSTRAP_MARKER" ]]; then
  install -o root -g root -m 0600 /dev/null "$BACKUP_BOOTSTRAP_MARKER"
  echo "First verified production backup requested..."
  if systemctl start artems-carbon-backup.service; then
    echo "First production backup and scratch restore verified."
  else
    echo "WARNING: backup verification failed; daily timer remains installed. Investigate logs." >&2
  fi
fi

echo "Full website + admin + API deployed on this VDS over HTTPS."

# User-requested ONE-TIME buyer-email layout review (02.12.2026).
# A durable root-only marker is created BEFORE attempting SMTP, so neither the
# second deploy invocation in Actions nor a retry can send accidental duplicates.
# This preview selects the already-paid 10 RUB promo, is read-only for PostgreSQL,
# never calls the bank, and can send only to the expected review recipient.
REVIEW_UNIT_SOURCE="$REPO_DIR/config/systemd/artems-carbon-mail-preview-20261202.service"
REVIEW_UNIT_TARGET="/etc/systemd/system/artems-carbon-mail-preview-20261202.service"
REVIEW_MARKER="$APP_ROOT/.email-preview-20261203-v2-attempted"
if [[ -f "$REVIEW_UNIT_SOURCE" && -f "$SERVER_DIR/src/email-review-send.js" ]]; then
  install -o root -g root -m 0644 "$REVIEW_UNIT_SOURCE" "$REVIEW_UNIT_TARGET"
  systemctl daemon-reload
  if [[ ! -e "$REVIEW_MARKER" ]]; then
    install -o root -g root -m 0600 /dev/null "$REVIEW_MARKER"
    echo "One-time email preview requested; running read-only preview sender..."
    if systemctl start artems-carbon-mail-preview-20261202.service; then
      echo "One-time email preview accepted by SMTP (check recipient inbox)."
    else
      echo "WARNING: email preview failed; no automatic retry. Review service logs." >&2
    fi
  else
    echo "One-time email preview already attempted; skipping to prevent duplicates."
  fi
fi



# Final customer-facing video-lesson confirmation preview (masked XXXX only).
# Read-only SMTP operation, no lesson number allocation, no bank calls or DB writes.
# Durable marker is placed BEFORE SMTP so repeated deploys do not resend.
LESSON_REVIEW_SOURCE="$REPO_DIR/config/systemd/artems-carbon-mail-lesson-approval-20261203.service"
LESSON_REVIEW_TARGET="/etc/systemd/system/artems-carbon-mail-lesson-approval-20261203.service"
LESSON_REVIEW_MARKER="$APP_ROOT/.email-lesson-approval-20261203-attempted"
if [[ -f "$LESSON_REVIEW_SOURCE" && -f "$SERVER_DIR/src/lesson-approval-send.js" ]]; then
  install -o root -g root -m 0644 "$LESSON_REVIEW_SOURCE" "$LESSON_REVIEW_TARGET"
  systemctl daemon-reload
  if [[ ! -e "$LESSON_REVIEW_MARKER" ]]; then
    install -o root -g root -m 0600 /dev/null "$LESSON_REVIEW_MARKER"
    echo "Sending one masked lesson email for approval..."
    if systemctl start artems-carbon-mail-lesson-approval-20261203.service; then
      echo "Masked lesson approval email accepted by SMTP (check inbox)."
    else
      echo "WARNING: masked lesson approval email was not accepted; no auto-retry." >&2
    fi
  else
    echo "Masked lesson approval was already attempted; no duplicate email."
  fi
fi


# User-requested final Telegram CTA test: one masked sample with the private
# invite read ONLY from VDS .env (never stored in GitHub or logs).
# Root-only marker is created before SMTP to prevent duplicate sends from
# repeated or parallel GitHub Actions deployment invocations.
TELEGRAM_REVIEW_SOURCE="$REPO_DIR/config/systemd/artems-carbon-mail-telegram-review-20261203.service"
TELEGRAM_REVIEW_TARGET="/etc/systemd/system/artems-carbon-mail-telegram-review-20261203.service"
TELEGRAM_REVIEW_MARKER="$APP_ROOT/.email-telegram-review-20261203-attempted"
if [[ -f "$TELEGRAM_REVIEW_SOURCE" && -f "$SERVER_DIR/src/telegram-review-send.js" ]]; then
  install -o root -g root -m 0644 "$TELEGRAM_REVIEW_SOURCE" "$TELEGRAM_REVIEW_TARGET"
  systemctl daemon-reload
  if [[ ! -e "$TELEGRAM_REVIEW_MARKER" ]]; then
    install -o root -g root -m 0600 /dev/null "$TELEGRAM_REVIEW_MARKER"
    echo "One-time masked Telegram CTA email requested; checking private VDS configuration..."
    if systemctl start artems-carbon-mail-telegram-review-20261203.service; then
      echo "One-time Telegram CTA review email accepted by SMTP."
    else
      echo "WARNING: Telegram CTA email review failed or invite missing; no automatic retry." >&2
    fi
  else
    echo "One-time Telegram CTA review already attempted; skipping duplicate."
  fi
fi
