#!/usr/bin/env bash
# Installs or updates the Scribe API on an Ubuntu server that already runs nginx.
#   sudo bash install.sh
# Safe to run again: it updates the code and keeps the saved key, team code and admin password.
set -euo pipefail

DOMAIN="${DOMAIN:-scribe-api.starkpeople.in}"
ORIGINS="${ALLOWED_ORIGINS:-https://scribe.starkpeople.in}"
SRC="${SRC:-https://raw.githubusercontent.com/starktvm-hrms/scribe/main/server/scribe-api.mjs}"
APP_DIR=/opt/scribe-api
DATA_DIR=/var/lib/scribe-api
SVC=scribe-api

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[31mError: %s\033[0m\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run this with sudo."
command -v nginx >/dev/null || die "nginx is not installed on this server."

say "1/6  Node.js"
NODE="$(command -v node || true)"
case "$NODE" in ""|/root/*|/home/*)
  echo "Installing the system Node.js package (the service can't use a Node from a home folder)…"
  apt-get update -qq && apt-get install -y -qq nodejs >/dev/null
  NODE=/usr/bin/node ;;
esac
MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$MAJOR" -ge 18 ] || die "Node.js 18 or newer is needed (found $("$NODE" -v))."
echo "Using $NODE ($("$NODE" -v))"

say "2/6  App files"
id -u scribe-api >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin scribe-api
mkdir -p "$APP_DIR" "$DATA_DIR"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || true)"
if [ -n "$HERE" ] && [ -f "$HERE/scribe-api.mjs" ]; then cp "$HERE/scribe-api.mjs" "$APP_DIR/"
else curl -fsSL "$SRC" -o "$APP_DIR/scribe-api.mjs"; fi
chown -R root:root "$APP_DIR"; chmod 755 "$APP_DIR"; chmod 644 "$APP_DIR/scribe-api.mjs"
chown scribe-api:scribe-api "$DATA_DIR"; chmod 700 "$DATA_DIR"

if [ ! -s "$DATA_DIR/config.json" ]; then
  say "3/6  Passwords (typed here only, stored as hashes)"
  while :; do
    read -rsp "Choose an ADMIN password (10+ characters, for the Scribe admin page): " A1 </dev/tty; echo
    read -rsp "Type it again: " A2 </dev/tty; echo
    [ "$A1" = "$A2" ] && [ "${#A1}" -ge 10 ] && break; echo "They didn't match or it's too short. Try again."
  done
  while :; do
    read -rsp "Choose the TEAM code (6+ characters, shared with your team): " T1 </dev/tty; echo
    [ "${#T1}" -ge 6 ] && break; echo "Too short. Try again."
  done
  AH="$(printf '%s' "$A1" | "$NODE" "$APP_DIR/scribe-api.mjs" hash)"
  TH="$(printf '%s' "$T1" | "$NODE" "$APP_DIR/scribe-api.mjs" hash)"
  unset A1 A2 T1
  umask 077
  printf '{\n  "adminHash": "%s",\n  "teamHash": "%s",\n  "model": "deepseek-chat"\n}\n' "$AH" "$TH" > "$DATA_DIR/config.json"
  chown scribe-api:scribe-api "$DATA_DIR/config.json"; chmod 600 "$DATA_DIR/config.json"
else
  say "3/6  Passwords: keeping the existing ones"
fi

say "4/6  Background service"
PORT="${PORT:-}"
if [ -z "$PORT" ] && [ -f /etc/systemd/system/$SVC.service ]; then PORT="$(sed -n 's/^Environment=PORT=//p' /etc/systemd/system/$SVC.service)"; fi
if [ -z "$PORT" ]; then
  for p in $(seq 8787 8799); do ss -ltn "( sport = :$p )" | grep -q ":$p" || { PORT=$p; break; }; done
fi
[ -n "$PORT" ] || die "no free port between 8787 and 8799."
cat > /etc/systemd/system/$SVC.service <<EOF
[Unit]
Description=Scribe API (minutes of meeting via DeepSeek)
After=network-online.target
Wants=network-online.target

[Service]
User=scribe-api
Group=scribe-api
Environment=PORT=$PORT
Environment=HOST=127.0.0.1
Environment=DATA_DIR=$DATA_DIR
Environment=ALLOWED_ORIGINS=$ORIGINS
ExecStart=$NODE $APP_DIR/scribe-api.mjs
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now $SVC >/dev/null
systemctl restart $SVC
sleep 1
curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null || { journalctl -u $SVC -n 20 --no-pager; die "the service did not start."; }
echo "Running on 127.0.0.1:$PORT"

say "5/6  nginx site for $DOMAIN"
if [ -d /etc/nginx/sites-available ]; then CONF=/etc/nginx/sites-available/$DOMAIN; LINK=/etc/nginx/sites-enabled/$DOMAIN
else CONF=/etc/nginx/conf.d/$DOMAIN.conf; LINK=""; fi
if [ -f "$CONF" ] && grep -q "managed by Certbot" "$CONF"; then
  sed -i "s#proxy_pass http://127.0.0.1:[0-9]*;#proxy_pass http://127.0.0.1:$PORT;#" "$CONF"
  echo "Kept the existing HTTPS config; updated the port."
else
  cat > "$CONF" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    client_max_body_size 4m;
    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
EOF
fi
[ -n "$LINK" ] && ln -sf "$CONF" "$LINK"
nginx -t 2>&1 | tail -2
systemctl reload nginx

say "6/6  HTTPS certificate"
if grep -q "managed by Certbot" "$CONF"; then echo "Already has a certificate."
elif command -v certbot >/dev/null; then
  certbot --nginx -d "$DOMAIN" --non-interactive --redirect --agree-tos --register-unsafely-without-email \
    || echo "certbot failed. Check that $DOMAIN points to this server, then run: sudo certbot --nginx -d $DOMAIN"
else
  echo "certbot is not installed. Run: sudo apt install -y certbot python3-certbot-nginx && sudo certbot --nginx -d $DOMAIN"
fi

say "Done."
curl -fsS "https://$DOMAIN/health" && echo || echo "(https://$DOMAIN/health is not answering yet)"
echo "Next: open https://scribe.starkpeople.in/#admin, enter the admin password and upload the DeepSeek API key."
