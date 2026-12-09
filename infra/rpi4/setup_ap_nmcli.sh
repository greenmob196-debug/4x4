#!/usr/bin/env bash
# EdgeGuard Faza 0 - Configure wlan0 as isolated WPA2 Wi-Fi Access Point via NetworkManager
# Target: Raspberry Pi 4 (Raspberry Pi OS 64-bit Bookworm)
set -euo pipefail

AP_CON_NAME="${AP_CON_NAME:-EdgeGuardAP}"
AP_SSID="${AP_SSID:-EdgeGuardAP}"
AP_PASS="${AP_PASS:-}"
AP_IFACE="${AP_IFACE:-wlan0}"
AP_CHANNEL="${AP_CHANNEL:-6}"
AP_IP_CIDR="${AP_IP_CIDR:-192.168.4.1/24}"

LEGACY_AP_PASS="EdgeGuard2026!"
PLACEHOLDER_AP_PASS="replace_with_wpa2_passphrase"

if [[ -z "${AP_PASS}" ]]; then
  echo "Eroare: variabila AP_PASS lipseste. Seteaza o parola WPA2-PSK privata (8-63 caractere) in mediu (ex. sudo AP_PASS='...' bash setup_ap_nmcli.sh) sau in /opt/edge_guard/.env." >&2
  exit 1
fi

if [[ "${AP_PASS}" == "${LEGACY_AP_PASS}" ]]; then
  echo "Eroare: AP_PASS nu poate folosi vechea parola publica implicita ('${LEGACY_AP_PASS}'). Alege o parola WPA2-PSK unica." >&2
  exit 1
fi

if [[ "${AP_PASS}" == "${PLACEHOLDER_AP_PASS}" ]]; then
  echo "Eroare: AP_PASS contine inca placeholder-ul din .env.example ('${PLACEHOLDER_AP_PASS}'). Inlocuieste-l cu o parola WPA2-PSK reala." >&2
  exit 1
fi

if [[ ${#AP_PASS} -lt 8 || ${#AP_PASS} -gt 63 ]]; then
  echo "Eroare: AP_PASS trebuie sa aiba intre 8 si 63 caractere (WPA2-PSK)." >&2
  exit 1
fi

if ! [[ "${AP_CHANNEL}" =~ ^([1-9]|1[0-3])$ ]]; then
  echo "Eroare: AP_CHANNEL trebuie sa fie intre 1 si 13 (banda 2.4 GHz bg)." >&2
  exit 1
fi

if [[ ${EUID} -ne 0 ]]; then
  echo "Eroare: ruleaza acest script cu sudo (root)." >&2
  exit 1
fi

# Asigura ca wifi nu este blocat de rfkill
rfkill unblock wifi || true

# Elimina profilul anterior daca exista (idempotent)
if nmcli -t -f NAME connection show | grep -Fxq "${AP_CON_NAME}"; then
  nmcli connection delete "${AP_CON_NAME}"
fi

# Creeaza profilul Access Point WPA2-AES cu canal fix si IP static + DHCP local (method shared)
nmcli connection add \
  type wifi \
  ifname "${AP_IFACE}" \
  con-name "${AP_CON_NAME}" \
  autoconnect yes \
  ssid "${AP_SSID}" \
  802-11-wireless.mode ap \
  802-11-wireless.band bg \
  802-11-wireless.channel "${AP_CHANNEL}" \
  wifi-sec.key-mgmt wpa-psk \
  wifi-sec.proto rsn \
  wifi-sec.pairwise ccmp \
  wifi-sec.group ccmp \
  wifi-sec.psk "${AP_PASS}" \
  ipv4.method shared \
  ipv4.addresses "${AP_IP_CIDR}" \
  ipv6.method disabled \
  connection.autoconnect-priority 100

# Activeaza profilul AP (va declansa automat /etc/NetworkManager/dispatcher.d/99-isolate-wlan0)
nmcli connection up "${AP_CON_NAME}"

echo "OK: Access Point '${AP_SSID}' activ pe ${AP_IFACE} (${AP_IP_CIDR}, canal ${AP_CHANNEL})."
