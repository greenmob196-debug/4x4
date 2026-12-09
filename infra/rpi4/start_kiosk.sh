#!/usr/bin/env bash
# /opt/edge_guard/start_kiosk.sh
# Target: Raspberry Pi 4 (OS 64-bit Bookworm, Wayland, ecran 7" 800x480, user pi)
set -euo pipefail

# Incarca optional variabile din /opt/edge_guard/.env (fara a esua daca lipsesc chei audio)
if [[ -f /opt/edge_guard/.env ]]; then
  set -a
  # shellcheck disable=SC1091
  source /opt/edge_guard/.env
  set +a
fi

HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8000/health}"
KIOSK_URL="${KIOSK_URL:-http://127.0.0.1:8000}"
HEALTH_TIMEOUT_SEC="${HEALTH_TIMEOUT_SEC:-60}"
AUDIO_SINK_MATCH="${AUDIO_SINK_MATCH:-${EDGE_AUDIO_SINK:-}}"
AUDIO_VOLUME="${AUDIO_VOLUME:-${EDGE_AUDIO_VOLUME:-0.85}}"
SCREEN_WIDTH="${SCREEN_WIDTH:-800}"
SCREEN_HEIGHT="${SCREEN_HEIGHT:-480}"

log() {
  printf '[edge-kiosk] %s\n' "$*" >&2
}

# 1. Curata fisierele lock Chromium ramase dupa opriri bruste
rm -f "${HOME}/.config/chromium/Singleton"*

# 2. Asteapta disponibilitatea endpoint-ului /health al serviciului edge-core
log "Asteptare backend pe ${HEALTH_URL} (timeout ${HEALTH_TIMEOUT_SEC}s)..."
deadline=$((SECONDS + HEALTH_TIMEOUT_SEC))
until curl -fsS --max-time 2 "${HEALTH_URL}" >/dev/null 2>&1; do
  if (( SECONDS >= deadline )); then
    log "ATENTIE: Timeout la ${HEALTH_URL}; se continua pornirea Chromium."
    break
  fi
  sleep 1
done

# 3. Configureaza si forteaza sink-ul audio prin PipeWire/WirePlumber (wpctl)
configure_audio_sink() {
  if ! command -v wpctl >/dev/null 2>&1; then
    log "ATENTIE: wpctl nu a fost gasit; se omite configurarea audio."
    return 0
  fi

  local wait_audio=$((SECONDS + 10))
  until wpctl status >/dev/null 2>&1; do
    if (( SECONDS >= wait_audio )); then
      log "ATENTIE: PipeWire/WirePlumber nu a raspuns la timp."
      return 0
    fi
    sleep 1
  done

  if [[ -n "${AUDIO_SINK_MATCH}" ]]; then
    local sink_id=""
    if [[ "${AUDIO_SINK_MATCH}" =~ ^[0-9]+$ ]]; then
      sink_id="${AUDIO_SINK_MATCH}"
    else
      sink_id="$(
        wpctl status | awk '
          /Sinks:/ { in_sinks=1; next }
          in_sinks && /Sources:|Filters:|Streams:|Video/ { in_sinks=0 }
          in_sinks { print }
        ' | grep -iF -- "${AUDIO_SINK_MATCH}" | sed -nE 's/^[^0-9]*([0-9]+)\..*/\1/p' | head -n 1
      )"
    fi

    if [[ -n "${sink_id}" ]]; then
      log "Setare sink audio implicit wpctl ID=${sink_id} (filtru='${AUDIO_SINK_MATCH}')."
      wpctl set-default "${sink_id}" || true
    else
      log "ATENTIE: Nu s-a gasit niciun sink audio care sa contina '${AUDIO_SINK_MATCH}'."
    fi
  fi

  wpctl set-mute @DEFAULT_AUDIO_SINK@ 0 || true
  wpctl set-volume @DEFAULT_AUDIO_SINK@ "${AUDIO_VOLUME}" || true
}

configure_audio_sink

# 4. Detecteaza binarul Chromium (Bookworm foloseste chromium sau chromium-browser)
CHROMIUM_BIN="$(command -v chromium-browser || command -v chromium || true)"
if [[ -z "${CHROMIUM_BIN}" ]]; then
  log "EROARE: Chromium nu este instalat."
  exit 1
fi

log "Pornire Chromium Kiosk (${SCREEN_WIDTH}x${SCREEN_HEIGHT}) -> ${KIOSK_URL}"
exec "${CHROMIUM_BIN}" \
  --kiosk \
  --noerrdialogs \
  --disable-infobars \
  --disable-session-crashed-bubble \
  --autoplay-policy=no-user-gesture-required \
  --ozone-platform-hint=auto \
  --window-size="${SCREEN_WIDTH},${SCREEN_HEIGHT}" \
  --window-position=0,0 \
  --check-for-update-interval=31536000 \
  "${KIOSK_URL}"
