#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run with: sudo bash agent/install.sh"
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
id fleitexlink >/dev/null 2>&1 || useradd --system --home /var/lib/fleitexlink --create-home --shell /usr/sbin/nologin fleitexlink
install -d -o root -g fleitexlink -m 0750 /opt/fleitexlink
install -d -o root -g root -m 0750 /etc/fleitexlink
install -o root -g root -m 0755 "$ROOT_DIR/fleitexlink_agent.py" /opt/fleitexlink/fleitexlink_agent.py
install -o root -g root -m 0644 "$ROOT_DIR/fleitexlink-agent.service" /etc/systemd/system/fleitexlink-agent.service

if [[ ! -f /etc/fleitexlink/agent.env ]]; then
  install -o root -g root -m 0600 /dev/null /etc/fleitexlink/agent.env
  cat > /etc/fleitexlink/agent.env <<'ENV'
FLEITEX_API_URL=https://fleitexlink.vercel.app
FLEITEX_AGENT_TOKEN=PASTE_ONE_TIME_CONNECTOR_TOKEN_HERE
FLEITEX_POLL_SECONDS=5
MIKROTIK_HOST=192.168.0.10
MIKROTIK_API_PORT=8728
MIKROTIK_USERNAME=fleitex-test
MIKROTIK_PASSWORD=PASTE_ROUTER_PASSWORD_HERE
ENV
  chmod 0600 /etc/fleitexlink/agent.env
  echo "Created /etc/fleitexlink/agent.env. Edit it and replace both placeholders before starting the service."
else
  echo "Existing /etc/fleitexlink/agent.env preserved."
fi

systemctl daemon-reload
echo "Installed. After editing /etc/fleitexlink/agent.env, run:"
echo "  sudo systemctl enable --now fleitexlink-agent"
echo "  sudo systemctl status fleitexlink-agent"
echo "  sudo journalctl -u fleitexlink-agent -f"
