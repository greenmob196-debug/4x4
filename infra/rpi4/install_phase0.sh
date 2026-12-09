#!/usr/bin/env bash
# EdgeGuard Faza 0 - Idempotent Installer for Raspberry Pi 4 (OS 64-bit Bookworm)
# Ruleaza din directorul infra/rpi4: sudo bash install_phase0.sh
set -euo pipefail

if [[ ${EUID} -ne 0 ]]; then
  echo "Eroare: ruleaza acest script cu sudo." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
INSTALL_DIR="/opt/edge_guard"
LINUX_USER="pi"

install -d -o "${LINUX_USER}" -g "${LINUX_USER}" -m 755 "${INSTALL_DIR}"

# 1. .env.example -> /opt/edge_guard/.env (nu suprascrie daca exista deja)
if [[ ! -f "${INSTALL_DIR}/.env" && -f "${REPO_ROOT}/.env.example" ]]; then
  install -o "${LINUX_USER}" -g "${LINUX_USER}" -m 600 "${REPO_ROOT}/.env.example" "${INSTALL_DIR}/.env"
  echo "Creat ${INSTALL_DIR}/.env din .env.example (completeaza secretele inainte de pornire)."
fi

# 2. Dispatcher NetworkManager pentru izolarea wlan0
install -o root -g root -m 755 "${SCRIPT_DIR}/99-isolate-wlan0" /etc/NetworkManager/dispatcher.d/99-isolate-wlan0

# 3. Configureaza si ridica Wi-Fi AP prin nmcli
bash "${SCRIPT_DIR}/setup_ap_nmcli.sh"

# 4. Unitati systemd
install -o root -g root -m 644 "${SCRIPT_DIR}/systemd/wlan0-powersave.service" /etc/systemd/system/wlan0-powersave.service
install -o root -g root -m 644 "${SCRIPT_DIR}/systemd/edge-core.service" /etc/systemd/system/edge-core.service
install -o root -g root -m 644 "${SCRIPT_DIR}/systemd/edge-vision.service" /etc/systemd/system/edge-vision.service

systemctl daemon-reload
systemctl enable --now wlan0-powersave.service
systemctl enable edge-core.service edge-vision.service

# 5. Script wrapper Kiosk 7" (800x480, Wayland + wpctl)
install -o "${LINUX_USER}" -g "${LINUX_USER}" -m 755 "${SCRIPT_DIR}/start_kiosk.sh" "${INSTALL_DIR}/start_kiosk.sh"

echo "OK: Faza 0 instalata. Editeaza ${INSTALL_DIR}/.env, apoi ruleaza:"
echo "  sudo systemctl restart edge-core.service edge-vision.service"
