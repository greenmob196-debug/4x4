#!/usr/bin/env bash
# EdgeGuard Phase 5 — Pre-Jury Automated Verification Script (verify_demo.sh)
# Ruleaza pe Raspberry Pi 4 inainte de demonstratia in fata juriului.
#
# Verificari executate:
#   1. vcgencmd get_throttled == 0x0 (alimentare stabila 5V/3A si fara thermal throttling)
#   2. Status stocare (/mnt/ssd montat + writable, sau fallback /var/lib/edge_guard writable)
#   3. timedatectl sincronizat (NTP / System clock synchronized: yes)
#   4. POST http://<IP_ETH0>:8000/api/acknowledge returneaza HTTP 403 (izolare control API)
#   5. GET  http://127.0.0.1:8000/health returneaza HTTP 200
#   6. sysctl -n net.ipv4.ip_forward == 0 si regula nftables FORWARD DROP pentru wlan0 activa

set -uo pipefail

HUB_PORT="${HUB_PORT:-8000}"
ETH_IFACE_EXPLICIT="${ETH_IFACE:-}"
ETH_IFACE="${ETH_IFACE:-eth0}"
WLAN_IFACE="${WLAN_IFACE:-wlan0}"
SSD_DIR="${SSD_DIR:-/mnt/ssd}"
FALLBACK_DIR="${FALLBACK_DIR:-/var/lib/edge_guard}"
ETH0_IP_OVERRIDE="${ETH0_IP:-}"

if [[ -t 1 ]]; then
  C_GREEN='\033[0;32m'
  C_RED='\033[0;31m'
  C_YELLOW='\033[0;33m'
  C_BLUE='\033[0;34m'
  C_BOLD='\033[1m'
  C_RESET='\033[0m'
else
  C_GREEN=''
  C_RED=''
  C_YELLOW=''
  C_BLUE=''
  C_BOLD=''
  C_RESET=''
fi

PASS_COUNT=0
FAIL_COUNT=0
WARN_COUNT=0

pass() {
  PASS_COUNT=$((PASS_COUNT + 1))
  printf "${C_GREEN}[PASS]${C_RESET} %s\n" "$1"
}

fail() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  printf "${C_RED}[FAIL]${C_RESET} %s\n" "$1"
}

warn() {
  WARN_COUNT=$((WARN_COUNT + 1))
  printf "${C_YELLOW}[WARN]${C_RESET} %s\n" "$1"
}

info() {
  printf "${C_BLUE}[INFO]${C_RESET} %s\n" "$1"
}

test_dir_writable() {
  local dir="$1"
  if [[ ! -d "${dir}" ]]; then
    return 1
  fi
  local probe="${dir}/.edgeguard_qa_write_$$"
  if ( : > "${probe}" ) 2>/dev/null; then
    rm -f "${probe}" 2>/dev/null || true
    return 0
  fi
  return 1
}

printf "${C_BOLD}============================================================${C_RESET}\n"
printf "${C_BOLD}  EdgeGuard Pre-Jury QA Check (Raspberry Pi 4 · Faza 5)${C_RESET}\n"
printf "${C_BOLD}============================================================${C_RESET}\n\n"

# ------------------------------------------------------------------------------
# 1. Verificare alimentare & thermal throttling (vcgencmd get_throttled == 0x0)
# ------------------------------------------------------------------------------
if command -v vcgencmd >/dev/null 2>&1; then
  THROTTLE_RAW="$(vcgencmd get_throttled 2>&1 || true)"
  THROTTLE_VAL="${THROTTLE_RAW#*=}"
  THROTTLE_VAL="${THROTTLE_VAL//[[:space:]]/}"
  if [[ "${THROTTLE_VAL}" == "0x0" ]]; then
    pass "vcgencmd get_throttled == 0x0 (fara undervoltage / thermal throttling)"
  else
    fail "vcgencmd get_throttled == '${THROTTLE_RAW}' (asteptat 0x0 — verifica sursa 5V/3A si racirea)"
  fi
else
  fail "Comanda 'vcgencmd' nu a fost gasita (rulezi pe Raspberry Pi OS?)"
fi

# ------------------------------------------------------------------------------
# 2. Verificare stocare (/mnt/ssd sau fallback /var/lib/edge_guard writable)
# ------------------------------------------------------------------------------
SSD_MOUNTED=false
if command -v mountpoint >/dev/null 2>&1 && mountpoint -q "${SSD_DIR}"; then
  SSD_MOUNTED=true
fi

if [[ "${SSD_MOUNTED}" == "true" ]] && test_dir_writable "${SSD_DIR}"; then
  pass "Stocare SSD activa si writable: ${SSD_DIR}"
elif test_dir_writable "${FALLBACK_DIR}"; then
  if [[ "${SSD_MOUNTED}" == "true" ]]; then
    warn "${SSD_DIR} este montat dar NU este writable; fallback ${FALLBACK_DIR} este writable"
  else
    warn "${SSD_DIR} nu este montat; fallback SD LOCAL ${FALLBACK_DIR} este writable"
  fi
  pass "Stocare fallback operationala si writable: ${FALLBACK_DIR}"
else
  fail "Nici ${SSD_DIR} (montat=${SSD_MOUNTED}), nici ${FALLBACK_DIR} nu sunt writable!"
fi

# ------------------------------------------------------------------------------
# 3. Verificare ceas sistem sincronizat (timedatectl)
# ------------------------------------------------------------------------------
if command -v timedatectl >/dev/null 2>&1; then
  NTP_SYNC="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)"
  if [[ "${NTP_SYNC}" == "yes" ]]; then
    pass "timedatectl sincronizat (NTPSynchronized=yes)"
  elif timedatectl status 2>/dev/null | grep -qiE 'System clock synchronized:[[:space:]]*yes'; then
    pass "timedatectl sincronizat (System clock synchronized: yes)"
  else
    fail "timedatectl NU este sincronizat (NTPSynchronized='${NTP_SYNC:-necunoscut}') — verifica conexiunea NTP/eth0"
  fi
else
  fail "Comanda 'timedatectl' nu a fost gasita"
fi

# ------------------------------------------------------------------------------
# 4. Verificare HTTP 200 pe GET http://127.0.0.1:8000/health
# ------------------------------------------------------------------------------
if command -v curl >/dev/null 2>&1; then
  HEALTH_OUT="$(curl -sS --connect-timeout 2 --max-time 3 -w $'\n%{http_code}' "http://127.0.0.1:${HUB_PORT}/health" 2>/dev/null || printf '\n000')"
  HEALTH_CODE="${HEALTH_OUT##*$'\n'}"
  HEALTH_BODY="${HEALTH_OUT%$'\n'*}"
  if [[ "${HEALTH_CODE}" == "200" ]]; then
    pass "GET http://127.0.0.1:${HUB_PORT}/health -> HTTP 200 (${HEALTH_BODY})"
  else
    fail "GET http://127.0.0.1:${HUB_PORT}/health -> HTTP ${HEALTH_CODE} (asteptat 200 — verifica edge-core.service)"
  fi
else
  fail "Comanda 'curl' nu este instalata"
fi

# ------------------------------------------------------------------------------
# 5. Verificare HTTP 403 pe POST http://<IP_ETH0_OR_USB0>:8000/api/acknowledge
# ------------------------------------------------------------------------------
ETH0_IP="${ETH0_IP_OVERRIDE}"
ACTIVE_UPLINK_IFACE="${ETH_IFACE}"
if [[ -z "${ETH0_IP}" ]] && command -v ip >/dev/null 2>&1; then
  ETH0_IP="$(ip -4 -o addr show dev "${ETH_IFACE}" scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n1 || true)"
  if [[ -z "${ETH0_IP}" && -z "${ETH_IFACE_EXPLICIT}" ]]; then
    USB0_IP="$(ip -4 -o addr show dev usb0 scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n1 || true)"
    if [[ -n "${USB0_IP}" ]]; then
      ETH0_IP="${USB0_IP}"
      ACTIVE_UPLINK_IFACE="usb0"
      info "eth0 nu are IPv4; fallback automat pe interfata de tethering usb0 (${ETH0_IP})."
    fi
  fi
fi

if [[ -z "${ETH0_IP}" ]]; then
  fail "Interfata ${ETH_IFACE} (si fallback usb0) nu are adresa IPv4 atribuita (nu pot testa POST http://<IP>:${HUB_PORT}/api/acknowledge; poti suprascrie cu ETH_IFACE=... sau ETH0_IP=...)"
elif command -v curl >/dev/null 2>&1; then
  ACK_CODE="$(curl -sS -o /dev/null --connect-timeout 2 --max-time 3 -w '%{http_code}' -X POST "http://${ETH0_IP}:${HUB_PORT}/api/acknowledge" 2>/dev/null || echo '000')"
  if [[ "${ACK_CODE}" == "403" ]]; then
    pass "POST http://${ETH0_IP}:${HUB_PORT}/api/acknowledge (${ACTIVE_UPLINK_IFACE}) -> HTTP 403 (middleware loopback activ)"
  else
    fail "POST http://${ETH0_IP}:${HUB_PORT}/api/acknowledge (${ACTIVE_UPLINK_IFACE}) -> HTTP ${ACK_CODE} (asteptat 403 — risc de securitate pe ${ACTIVE_UPLINK_IFACE}!)"
  fi
fi

# ------------------------------------------------------------------------------
# 6. Verificare izolare retea: ip_forward == 0 si nftables FORWARD DROP pe wlan0
# ------------------------------------------------------------------------------
IP_FWD="$(sysctl -n net.ipv4.ip_forward 2>/dev/null || echo 'err')"
if [[ "${IP_FWD}" == "0" ]]; then
  pass "sysctl -n net.ipv4.ip_forward == 0"
else
  fail "sysctl -n net.ipv4.ip_forward == '${IP_FWD}' (asteptat 0!)"
fi

NFT_CMD=""
if [[ "${EUID}" -eq 0 ]]; then
  NFT_CMD="nft"
elif command -v sudo >/dev/null 2>&1 && sudo -n nft list ruleset >/dev/null 2>&1; then
  NFT_CMD="sudo -n nft"
elif command -v nft >/dev/null 2>&1; then
  NFT_CMD="nft"
fi

if [[ -z "${NFT_CMD}" ]]; then
  fail "Nu pot executa 'nft' (instaleaza nftables sau ruleaza scriptul cu sudo)"
else
  NFT_RULESET="$(${NFT_CMD} list ruleset 2>/dev/null || true)"
  if [[ -z "${NFT_RULESET}" ]]; then
    fail "Nu am putut citi ruleset-ul nftables (ruleaza 'sudo ./verify_demo.sh' pentru acces root la nft)"
  elif printf '%s\n' "${NFT_RULESET}" | grep -q 'hook forward' \
    && printf '%s\n' "${NFT_RULESET}" | grep -qE "iifname \"${WLAN_IFACE}\".*drop"; then
    pass "Regula nftables FORWARD DROP pentru iifname \"${WLAN_IFACE}\" este activa"
  else
    fail "Regula nftables FORWARD DROP pentru iifname \"${WLAN_IFACE}\" LIPSESTE din ruleset!"
  fi
fi

# ------------------------------------------------------------------------------
# Rezumat Final
# ------------------------------------------------------------------------------
printf "\n${C_BOLD}------------------------------------------------------------${C_RESET}\n"
printf "Rezultat: ${C_GREEN}%d PASS${C_RESET} | ${C_YELLOW}%d WARN${C_RESET} | ${C_RED}%d FAIL${C_RESET}\n" \
  "${PASS_COUNT}" "${WARN_COUNT}" "${FAIL_COUNT}"

if [[ "${FAIL_COUNT}" -eq 0 ]]; then
  printf "${C_GREEN}${C_BOLD}STATUS: READY FOR DEMO${C_RESET}\n"
  exit 0
else
  printf "${C_RED}${C_BOLD}STATUS: NOT READY — remediaza erorile de mai sus inainte de juriu!${C_RESET}\n"
  exit 1
fi
