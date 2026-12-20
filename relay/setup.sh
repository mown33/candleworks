#!/usr/bin/env bash
# Candleworks relay installer for an Ubuntu server (Oracle Cloud Always Free etc).
# Run on the server:  curl -fsSL https://raw.githubusercontent.com/mown33/candleworks/main/relay/setup.sh | sudo bash
# Re-running is safe: it updates the code and keeps the saved key unless you choose to replace it.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "sudo 로 실행해 주세요"; exit 1; }

REPO=https://github.com/mown33/candleworks.git
DIR=/opt/candleworks
ENVF=/etc/candleworks-relay.env
SB_URL=https://ovtsdyxltkbcrsgehvec.supabase.co
SB_KEY=sb_publishable_qf_oYRIDdNdbYiCoY-hIcA_Szef-uh1

echo "== 1/6 필요한 프로그램 설치"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https iptables-persistent
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi

echo "== 2/6 중계 프로그램 내려받기"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only; else git clone --depth 1 "$REPO" "$DIR"; fi
id candleworks >/dev/null 2>&1 || useradd --system --home "$DIR" --shell /usr/sbin/nologin candleworks
(cd "$DIR/relay" && npm ci --omit=dev --no-audit --no-fund)

echo "== 3/6 토스증권 키 저장 (화면에 보이지 않아요)"
ask_key=1
if [ -f "$ENVF" ]; then
  read -r -p "이미 저장된 키가 있어요. 새 키로 바꿀까요? (y/N) " a </dev/tty
  [ "${a:-N}" = y ] || [ "${a:-N}" = Y ] || ask_key=0
fi
if [ "$ask_key" = 1 ]; then
  read -r -p "토스증권 client_id 붙여넣기: " CID </dev/tty
  read -r -s -p "토스증권 client_secret 붙여넣기 (입력해도 안 보여요): " CSEC </dev/tty; echo
  read -r -p "Candleworks 로그인 이메일 (이 계정만 쓸 수 있게 해요): " EMAIL </dev/tty
  umask 077
  cat > "$ENVF" <<EOF
TOSS_CLIENT_ID=$CID
TOSS_CLIENT_SECRET=$CSEC
ALLOWED_USERS=$EMAIL
ALLOWED_ORIGINS=https://mown33.github.io
SUPABASE_URL=$SB_URL
SUPABASE_KEY=$SB_KEY
PORT=8787
EOF
  chmod 600 "$ENVF"; chown root:root "$ENVF"
fi

echo "== 4/6 자동 실행 등록"
cat > /etc/systemd/system/candleworks-relay.service <<EOF
[Unit]
Description=Candleworks relay
After=network-online.target
Wants=network-online.target
[Service]
User=candleworks
EnvironmentFile=$ENVF
WorkingDirectory=$DIR/relay
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable candleworks-relay >/dev/null
systemctl restart candleworks-relay

echo "== 5/6 인터넷 주소(https) 연결"
IP=$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')
HOST="$(echo "$IP" | tr . -).sslip.io"
cat > /etc/caddy/Caddyfile <<EOF
$HOST {
  reverse_proxy 127.0.0.1:8787
}
EOF
# Oracle Ubuntu images block incoming ports with iptables; open 80 and 443.
for p in 80 443; do
  iptables -C INPUT -p tcp --dport $p -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp -m state --state NEW --dport $p -j ACCEPT
done
netfilter-persistent save >/dev/null 2>&1 || true
systemctl restart caddy

echo "== 6/6 확인"
sleep 3
systemctl is-active --quiet candleworks-relay && echo "중계 프로그램: 실행 중" || echo "중계 프로그램: 문제 있음 (journalctl -u candleworks-relay -n 50)"
echo
echo "------------------------------------------------------------"
echo " 서버 IP (토스증권 '허용 IP'에 등록):  $IP"
echo " 중계 서버 주소 (Candleworks 설정에 입력): https://$HOST"
echo " 확인용: 브라우저로 https://$HOST/health 를 열면 {\"ok\":true...} 가 보여야 해요"
echo " (처음 몇 분은 인증서 발급 중이라 안 열릴 수 있어요)"
echo "------------------------------------------------------------"
