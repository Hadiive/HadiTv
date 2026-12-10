#!/usr/bin/env bash
# NEXUS+ one-command install for a fresh Ubuntu VPS (tested target: Oracle Cloud Always Free, Ubuntu 22.04/24.04).
#   curl -fsSL https://raw.githubusercontent.com/Hadiive/HadiTv/claude/relaxed-heisenberg-wu7y0d/nexus/scripts/install-vps.sh -o install.sh && bash install.sh
# Safe to run again (it updates the code and restarts). Asks before nothing destructive; never sends your keys anywhere.
set -euo pipefail

REPO="${NEXUS_REPO:-https://github.com/Hadiive/HadiTv.git}"
BRANCH="${NEXUS_BRANCH:-claude/relaxed-heisenberg-wu7y0d}"
DIR="${NEXUS_DIR:-$HOME/haditv}"
say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"

say "1/6 ذاكرة إضافية (swap) — small VMs (1 GB) need it to build"
mem_kb=$(awk '/MemTotal/ {print $2}' /proc/meminfo)
if [ "$(swapon --show --noheadings | wc -l)" -eq 0 ] && [ "$mem_kb" -lt 4000000 ]; then
  $SUDO fallocate -l 2G /swapfile || $SUDO dd if=/dev/zero of=/swapfile bs=1M count=2048
  $SUDO chmod 600 /swapfile && $SUDO mkswap /swapfile >/dev/null && $SUDO swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | $SUDO tee -a /etc/fstab >/dev/null
fi

say "2/6 Docker"
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | $SUDO sh
  $SUDO usermod -aG docker "$(id -un)" || true
fi
DOCKER="docker"; docker info >/dev/null 2>&1 || DOCKER="$SUDO docker"

say "3/6 فتح المنافذ 80 و443 — Oracle images block them in iptables by default"
if command -v iptables >/dev/null; then
  for p in 80 443; do
    $SUDO iptables -C INPUT -p tcp --dport "$p" -j ACCEPT 2>/dev/null || $SUDO iptables -I INPUT 5 -p tcp --dport "$p" -j ACCEPT 2>/dev/null || $SUDO iptables -I INPUT -p tcp --dport "$p" -j ACCEPT
  done
  $SUDO iptables -C INPUT -p udp --dport 443 -j ACCEPT 2>/dev/null || $SUDO iptables -I INPUT 5 -p udp --dport 443 -j ACCEPT 2>/dev/null || true
  if command -v netfilter-persistent >/dev/null; then $SUDO netfilter-persistent save >/dev/null 2>&1 || true; fi
fi

say "4/6 تنزيل NEXUS+ (code)"
command -v git >/dev/null || ($SUDO apt-get update -y && $SUDO apt-get install -y git)
if [ -d "$DIR/.git" ]; then git -C "$DIR" fetch -q origin "$BRANCH" && git -C "$DIR" checkout -q -B "$BRANCH" FETCH_HEAD
else git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$DIR"; fi
cd "$DIR/nexus"

say "5/6 الإعداد (setup wizard)"
IP=$(curl -fsS --max-time 5 https://api.ipify.org || curl -fsS --max-time 5 https://ifconfig.me || true)
DEF=""; [ -n "$IP" ] && DEF="$(echo "$IP" | tr . -).sslip.io"
if [ ! -f .env ] || [ "${NEXUS_RECONFIGURE:-}" = 1 ]; then
  $DOCKER run --rm -it -v "$PWD":/w -w /w -e NEXUS_DEFAULT_DOMAIN="$DEF" node:22-slim node scripts/setup.mjs </dev/tty
  $SUDO chown "$(id -u):$(id -g)" .env* 2>/dev/null || true
fi
if [ "$mem_kb" -lt 2000000 ] && ! grep -q '^APP_MEM_LIMIT=' .env; then echo 'APP_MEM_LIMIT=450m' >> .env; fi

say "6/6 التشغيل (build + start) — the first build can take 10–20 minutes on a 1 GB machine"
COMPOSE="-f docker-compose.yml"; grep -q '^NEXUS_MODE=media' .env && COMPOSE="$COMPOSE -f docker-compose.media.yml"
$DOCKER compose $COMPOSE up -d --build

URL=$(grep '^PUBLIC_URL=' .env | cut -d= -f2-)
say "✅ جاهز / Done:  $URL"
echo "  - افتح الرابط بعد دقيقة (Caddy يصدر شهادة HTTPS). / Open it in a minute (HTTPS certificate)."
echo "  - Discord Redirect: $URL/api/auth/discord/callback"
grep -q '^DISCORD_BOT_TOKEN=.\+' .env && echo "  - تسجيل أوامر البوت / register commands:  cd $DIR/nexus && $DOCKER compose exec app node dist/register-cli.js"
echo "  - السجل / logs:  cd $DIR/nexus && $DOCKER compose logs -f app"
echo "  - تحديث / update: bash $DIR/nexus/scripts/install-vps.sh"
