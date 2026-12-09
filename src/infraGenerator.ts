export type SectionId = 'env' | 'network' | 'systemd' | 'kiosk' | 'deploy';

export interface Phase0Config {
  // Wi-Fi AP & Isolation
  apSsid: string;
  apPassphrase: string;
  apChannel: number;
  apInterface: string;
  apIpCidr: string;

  // Services & Python Runtime
  linuxUser: string;
  installDir: string;
  uvicornTarget: string;
  corePort: number;
  visionScript: string;

  // Kiosk 7" Wayland + Audio
  kioskUrl: string;
  healthUrl: string;
  healthTimeoutSec: number;
  audioSinkMatch: string;
  audioVolume: string;
  screenWidth: number;
  screenHeight: number;
}

export const DEFAULT_CONFIG: Phase0Config = {
  apSsid: 'EdgeGuardAP',
  apPassphrase: 'EdgeGuard2026!',
  apChannel: 6,
  apInterface: 'wlan0',
  apIpCidr: '192.168.4.1/24',

  linuxUser: 'pi',
  installDir: '/opt/edge_guard',
  uvicornTarget: 'hub:app',
  corePort: 8000,
  visionScript: 'vision.py',

  kioskUrl: 'http://127.0.0.1:8000',
  healthUrl: 'http://127.0.0.1:8000/health',
  healthTimeoutSec: 60,
  audioSinkMatch: '',
  audioVolume: '0.85',
  screenWidth: 800,
  screenHeight: 480,
};

export interface ValidationIssue {
  field: keyof Phase0Config;
  severity: 'error' | 'warning';
  message: string;
}

export interface GeneratedArtifact {
  id: string;
  section: SectionId;
  title: string;
  filename: string;
  targetPath: string;
  permissions: string;
  owner: string;
  language: 'bash' | 'ini' | 'env';
  summary: string;
  content: string;
}

export interface VerificationStep {
  id: string;
  title: string;
  command: string;
  expected: string;
}

/**
 * Safe POSIX single-quote shell escaping so user-configured strings never break scripts.
 */
function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function stripTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

export function extractIpFromCidr(cidr: string): string {
  return cidr.split('/')[0] || '192.168.4.1';
}

export function validateConfig(cfg: Phase0Config): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!cfg.apSsid.trim() || cfg.apSsid.length > 32) {
    issues.push({
      field: 'apSsid',
      severity: 'error',
      message: 'SSID-ul Wi-Fi trebuie să aibă între 1 și 32 de caractere.',
    });
  }

  if (cfg.apPassphrase.length < 8 || cfg.apPassphrase.length > 63) {
    issues.push({
      field: 'apPassphrase',
      severity: 'error',
      message: 'Parola WPA2-PSK trebuie să aibă între 8 și 63 de caractere.',
    });
  } else if (cfg.apPassphrase === DEFAULT_CONFIG.apPassphrase) {
    issues.push({
      field: 'apPassphrase',
      severity: 'warning',
      message: 'Folosești parola demonstrativă WPA2; schimb-o înainte de deployment în producție.',
    });
  }

  if (!Number.isInteger(cfg.apChannel) || cfg.apChannel < 1 || cfg.apChannel > 13) {
    issues.push({
      field: 'apChannel',
      severity: 'error',
      message: 'Canalul Wi-Fi 2.4 GHz (band bg) trebuie să fie între 1 și 13.',
    });
  }

  if (!/^[a-zA-Z0-9_-]{2,15}$/.test(cfg.apInterface)) {
    issues.push({
      field: 'apInterface',
      severity: 'error',
      message: 'Numele interfeței Linux trebuie să fie alfanumeric (ex. wlan0).',
    });
  }

  if (
    !/^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)\/(?:[8-9]|[12]\d|30)$/.test(
      cfg.apIpCidr.trim()
    )
  ) {
    issues.push({
      field: 'apIpCidr',
      severity: 'error',
      message: 'Adresa IP statică trebuie să fie în format CIDR valid (ex. 192.168.4.1/24).',
    });
  }

  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(cfg.linuxUser)) {
    issues.push({
      field: 'linuxUser',
      severity: 'error',
      message: 'Utilizatorul Linux nu are un format POSIX valid (ex. pi).',
    });
  }

  if (!cfg.installDir.startsWith('/') || /\s/.test(cfg.installDir)) {
    issues.push({
      field: 'installDir',
      severity: 'error',
      message: 'Directorul de instalare trebuie să fie o cale absolută fără spații (ex. /opt/edge_guard).',
    });
  }

  if (!Number.isInteger(cfg.corePort) || cfg.corePort < 1024 || cfg.corePort > 65535) {
    issues.push({
      field: 'corePort',
      severity: 'error',
      message: 'Portul pentru utilizator non-root trebuie să fie între 1024 și 65535.',
    });
  }

  if (!/^[a-zA-Z0-9_.-]+:[a-zA-Z0-9_]+$/.test(cfg.uvicornTarget.trim())) {
    issues.push({
      field: 'uvicornTarget',
      severity: 'error',
      message: 'Ținta Uvicorn trebuie să respecte formatul modul:obiect (ex. app.main:app).',
    });
  }

  if (!cfg.visionScript.trim() || /\s/.test(cfg.visionScript)) {
    issues.push({
      field: 'visionScript',
      severity: 'error',
      message: 'Numele scriptului Python pentru vision nu poate fi gol și nu poate conține spații.',
    });
  }

  const vol = Number(cfg.audioVolume);
  if (Number.isNaN(vol) || vol < 0 || vol > 1.5) {
    issues.push({
      field: 'audioVolume',
      severity: 'error',
      message: 'Volumul wpctl trebuie să fie un număr între 0.00 și 1.50 (ex. 0.85).',
    });
  }

  if (!/^https?:\/\/.+/.test(cfg.healthUrl.trim())) {
    issues.push({
      field: 'healthUrl',
      severity: 'error',
      message: 'URL-ul de verificare /health trebuie să înceapă cu http:// sau https://.',
    });
  }

  if (!/^https?:\/\/.+/.test(cfg.kioskUrl.trim())) {
    issues.push({
      field: 'kioskUrl',
      severity: 'error',
      message: 'URL-ul Kiosk trebuie să înceapă cu http:// sau https://.',
    });
  }

  return issues;
}

export function generateEnvExample(cfg: Phase0Config): string {
  const dir = stripTrailingSlash(cfg.installDir);
  const ip = extractIpFromCidr(cfg.apIpCidr);
  return `# EdgeGuard - Faza 0 Environment Template
# Copiază în ${dir}/.env și setează permisiuni restrictive:
#   sudo chown ${cfg.linuxUser}:${cfg.linuxUser} ${dir}/.env && sudo chmod 600 ${dir}/.env

# Credențiale notificări Telegram
TELEGRAM_BOT_TOKEN=replace_with_telegram_bot_token
TELEGRAM_CHAT_ID=replace_with_telegram_chat_id

# Cheie API locală EdgeGuard (generează cu: openssl rand -hex 32)
EDGE_API_KEY=replace_with_edge_api_key

# Binding server ASGI (accesibil local pe 127.0.0.1:${cfg.corePort} și pe AP ${ip}:${cfg.corePort})
EDGE_HOST=0.0.0.0
EDGE_PORT=${cfg.corePort}

# Selector opțional sink audio PipeWire/wpctl (ID numeric sau substring ex. HDMI, USB, bcm2835)
EDGE_AUDIO_SINK=${cfg.audioSinkMatch}
EDGE_AUDIO_VOLUME=${cfg.audioVolume}
`;
}

export function generateNmcliScript(cfg: Phase0Config): string {
  return `#!/usr/bin/env bash
# EdgeGuard Faza 0 - Configurare ${cfg.apInterface} ca Wi-Fi Access Point WPA2 prin nmcli
# Țintă: Raspberry Pi 4 (Raspberry Pi OS 64-bit Bookworm)
set -euo pipefail

if [[ \${EUID} -ne 0 ]]; then
  echo "Eroare: rulează acest script cu sudo (root)." >&2
  exit 1
fi

AP_CON_NAME=\${AP_CON_NAME:-${shQuote(cfg.apSsid)}}
AP_SSID=\${AP_SSID:-${shQuote(cfg.apSsid)}}
AP_PASS=\${AP_PASS:-${shQuote(cfg.apPassphrase)}}
AP_IFACE=\${AP_IFACE:-${shQuote(cfg.apInterface)}}
AP_CHANNEL=\${AP_CHANNEL:-${shQuote(String(cfg.apChannel))}}
AP_IP_CIDR=\${AP_IP_CIDR:-${shQuote(cfg.apIpCidr)}}

if [[ \${#AP_PASS} -lt 8 || \${#AP_PASS} -gt 63 ]]; then
  echo "Eroare: AP_PASS trebuie să aibă între 8 și 63 caractere (WPA2-PSK)." >&2
  exit 1
fi

if ! [[ "\${AP_CHANNEL}" =~ ^([1-9]|1[0-3])$ ]]; then
  echo "Eroare: AP_CHANNEL trebuie să fie între 1 și 13 (banda 2.4 GHz bg)." >&2
  exit 1
fi

# Asigură deblocarea interfeței Wi-Fi
rfkill unblock wifi || true

# Elimină profilul anterior pentru rulare idempotentă
if nmcli -t -f NAME connection show | grep -Fxq "\${AP_CON_NAME}"; then
  nmcli connection delete "\${AP_CON_NAME}"
fi

# Creează profilul Access Point WPA2-AES cu canal fix și IP static + DHCP local (method shared)
nmcli connection add \\
  type wifi \\
  ifname "\${AP_IFACE}" \\
  con-name "\${AP_CON_NAME}" \\
  autoconnect yes \\
  ssid "\${AP_SSID}" \\
  802-11-wireless.mode ap \\
  802-11-wireless.band bg \\
  802-11-wireless.channel "\${AP_CHANNEL}" \\
  wifi-sec.key-mgmt wpa-psk \\
  wifi-sec.proto rsn \\
  wifi-sec.pairwise ccmp \\
  wifi-sec.group ccmp \\
  wifi-sec.psk "\${AP_PASS}" \\
  ipv4.method shared \\
  ipv4.addresses "\${AP_IP_CIDR}" \\
  ipv6.method disabled \\
  connection.autoconnect-priority 100

# Activează AP-ul (declanșează automat /etc/NetworkManager/dispatcher.d/99-isolate-wlan0)
nmcli connection up "\${AP_CON_NAME}"

echo "OK: Access Point '\${AP_SSID}' activ pe \${AP_IFACE} (\${AP_IP_CIDR}, canal \${AP_CHANNEL})."
`;
}

export function generateDispatcherScript(cfg: Phase0Config): string {
  const ip = extractIpFromCidr(cfg.apIpCidr);
  return `#!/usr/bin/env bash
# /etc/NetworkManager/dispatcher.d/99-isolate-wlan0
# Permisiuni obligatorii:
#   sudo chown root:root /etc/NetworkManager/dispatcher.d/99-isolate-wlan0
#   sudo chmod 755 /etc/NetworkManager/dispatcher.d/99-isolate-wlan0
#
# Scop:
#   1. Aplică sysctl -w net.ipv4.ip_forward=0 după activarea modului shared pe ${cfg.apInterface}.
#   2. Aplică regula nftables FORWARD DROP exclusiv pentru iifname "${cfg.apInterface}".
#   3. Nu afectează eth0/usb0 și păstrează traficul local INPUT către ${ip}:${cfg.corePort} (plus DHCP/DNS).
set -euo pipefail

IFACE="\${1:-}"
ACTION="\${2:-}"
TARGET_IFACE=${shQuote(cfg.apInterface)}

if [[ "\${IFACE}" != "\${TARGET_IFACE}" ]]; then
  exit 0
fi

case "\${ACTION}" in
  up|dhcp4-change|reapply)
    /usr/sbin/sysctl -w net.ipv4.ip_forward=0 >/dev/null

    # Înlocuiește idempotent doar tabela dedicată (fără flush global nftables)
    /usr/sbin/nft delete table inet edgeguard_isolate 2>/dev/null || true
    /usr/sbin/nft -f - <<'EOF'
table inet edgeguard_isolate {
  chain forward {
    type filter hook forward priority filter - 10; policy accept;
    iifname "${cfg.apInterface}" drop
  }
}
EOF
    logger -t edgeguard-net "Izolare aplicată pentru \${TARGET_IFACE}: ip_forward=0 și nftables forward drop."
    ;;
  down)
    /usr/sbin/nft delete table inet edgeguard_isolate 2>/dev/null || true
    ;;
  *)
    ;;
esac
`;
}

export function generatePowersaveUnit(cfg: Phase0Config): string {
  return `[Unit]
Description=Disable Wi-Fi power saving on ${cfg.apInterface} for EdgeGuard AP stability
After=NetworkManager.service sys-subsystem-net-devices-${cfg.apInterface}.device
Wants=NetworkManager.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/iw dev ${cfg.apInterface} set power_save off
CapabilityBoundingSet=CAP_NET_ADMIN
AmbientCapabilities=CAP_NET_ADMIN
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
`;
}

export function generateCoreUnit(cfg: Phase0Config): string {
  const dir = stripTrailingSlash(cfg.installDir);
  return `[Unit]
Description=EdgeGuard Core API Service (Uvicorn)
After=network-online.target NetworkManager.service wlan0-powersave.service
Wants=network-online.target

[Service]
Type=simple
User=${cfg.linuxUser}
Group=${cfg.linuxUser}
WorkingDirectory=${dir}
EnvironmentFile=${dir}/.env
Environment=PYTHONUNBUFFERED=1
ExecStart=${dir}/venv/bin/python -m uvicorn ${cfg.uvicornTarget} --host 0.0.0.0 --port ${cfg.corePort}
Restart=on-failure
RestartSec=3
TimeoutStopSec=15
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=${dir} -/mnt/ssd -/var/lib/edge_guard

[Install]
WantedBy=multi-user.target
`;
}

export function generateVisionUnit(cfg: Phase0Config): string {
  const dir = stripTrailingSlash(cfg.installDir);
  const scriptPath = cfg.visionScript.startsWith('/')
    ? cfg.visionScript
    : `${dir}/${cfg.visionScript}`;
  return `[Unit]
Description=EdgeGuard Vision Pipeline Service
After=network-online.target edge-core.service
Wants=edge-core.service

[Service]
Type=simple
User=${cfg.linuxUser}
Group=${cfg.linuxUser}
SupplementaryGroups=video render
WorkingDirectory=${dir}
EnvironmentFile=${dir}/.env
Environment=PYTHONUNBUFFERED=1
ExecStart=${dir}/venv/bin/python ${scriptPath}
Restart=on-failure
RestartSec=3
TimeoutStopSec=15
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=${dir} -/mnt/ssd -/var/lib/edge_guard

[Install]
WantedBy=multi-user.target
`;
}

export function generateKioskScript(cfg: Phase0Config): string {
  const dir = stripTrailingSlash(cfg.installDir);
  return `#!/usr/bin/env bash
# ${dir}/start_kiosk.sh
# Țintă: Raspberry Pi 4 (OS 64-bit Bookworm, Wayland, ecran 7" ${cfg.screenWidth}x${cfg.screenHeight}, user ${cfg.linuxUser})
set -euo pipefail

if [[ -f ${shQuote(`${dir}/.env`)} ]]; then
  set -a
  # shellcheck disable=SC1091
  source ${shQuote(`${dir}/.env`)}
  set +a
fi

HEALTH_URL=\${HEALTH_URL:-${shQuote(cfg.healthUrl)}}
KIOSK_URL=\${KIOSK_URL:-${shQuote(cfg.kioskUrl)}}
HEALTH_TIMEOUT_SEC=\${HEALTH_TIMEOUT_SEC:-${cfg.healthTimeoutSec}}
AUDIO_SINK_MATCH=\${AUDIO_SINK_MATCH:-\${EDGE_AUDIO_SINK:-${shQuote(cfg.audioSinkMatch)}}}
AUDIO_VOLUME=\${AUDIO_VOLUME:-\${EDGE_AUDIO_VOLUME:-${shQuote(cfg.audioVolume)}}}
SCREEN_WIDTH=\${SCREEN_WIDTH:-${cfg.screenWidth}}
SCREEN_HEIGHT=\${SCREEN_HEIGHT:-${cfg.screenHeight}}

log() {
  printf '[edge-kiosk] %s\\n' "\$*" >&2
}

# 1. Șterge fișierele lock Chromium rămase după opriri bruște
rm -f "\${HOME}/.config/chromium/Singleton"*

# 2. Așteaptă disponibilitatea backend-ului pe ${cfg.healthUrl}
log "Așteptare backend pe \${HEALTH_URL} (timeout \${HEALTH_TIMEOUT_SEC}s)..."
deadline=\$((SECONDS + HEALTH_TIMEOUT_SEC))
until curl -fsS --max-time 2 "\${HEALTH_URL}" >/dev/null 2>&1; do
  if (( SECONDS >= deadline )); then
    log "ATENȚIE: Timeout la \${HEALTH_URL}; se continuă pornirea Chromium."
    break
  fi
  sleep 1
done

# 3. Forțează sink-ul audio prin PipeWire/WirePlumber (wpctl)
configure_audio_sink() {
  if ! command -v wpctl >/dev/null 2>&1; then
    log "ATENȚIE: wpctl nu a fost găsit; se omite configurarea audio."
    return 0
  fi

  local wait_audio=\$((SECONDS + 10))
  until wpctl status >/dev/null 2>&1; do
    if (( SECONDS >= wait_audio )); then
      log "ATENȚIE: PipeWire/WirePlumber nu a răspuns la timp."
      return 0
    fi
    sleep 1
  done

  if [[ -n "\${AUDIO_SINK_MATCH}" ]]; then
    local sink_id=""
    if [[ "\${AUDIO_SINK_MATCH}" =~ ^[0-9]+$ ]]; then
      sink_id="\${AUDIO_SINK_MATCH}"
    else
      sink_id="\$(
        wpctl status | awk '
          /Sinks:/ { in_sinks=1; next }
          in_sinks && /Sources:|Filters:|Streams:|Video/ { in_sinks=0 }
          in_sinks { print }
        ' | grep -iF -- "\${AUDIO_SINK_MATCH}" | sed -nE 's/^[^0-9]*([0-9]+)\\..*/\\1/p' | head -n 1
      )"
    fi

    if [[ -n "\${sink_id}" ]]; then
      log "Setare sink audio implicit wpctl ID=\${sink_id} (filtru='\${AUDIO_SINK_MATCH}')."
      wpctl set-default "\${sink_id}" || true
    else
      log "ATENȚIE: Nu s-a găsit niciun sink audio care să conțină '\${AUDIO_SINK_MATCH}'."
    fi
  fi

  wpctl set-mute @DEFAULT_AUDIO_SINK@ 0 || true
  wpctl set-volume @DEFAULT_AUDIO_SINK@ "\${AUDIO_VOLUME}" || true
}

configure_audio_sink

# 4. Pornește Chromium în mod Kiosk (Wayland nativ Bookworm, ${cfg.screenWidth}x${cfg.screenHeight})
CHROMIUM_BIN="\$(command -v chromium-browser || command -v chromium || true)"
if [[ -z "\${CHROMIUM_BIN}" ]]; then
  log "EROARE: Chromium nu este instalat."
  exit 1
fi

log "Pornire Chromium Kiosk (\${SCREEN_WIDTH}x\${SCREEN_HEIGHT}) -> \${KIOSK_URL}"
exec "\${CHROMIUM_BIN}" \\
  --kiosk \\
  --noerrdialogs \\
  --disable-infobars \\
  --disable-session-crashed-bubble \\
  --autoplay-policy=no-user-gesture-required \\
  --ozone-platform-hint=auto \\
  --window-size="\${SCREEN_WIDTH},\${SCREEN_HEIGHT}" \\
  --window-position=0,0 \\
  --check-for-update-interval=31536000 \\
  "\${KIOSK_URL}"
`;
}

export function generateAllArtifacts(cfg: Phase0Config): GeneratedArtifact[] {
  const dir = stripTrailingSlash(cfg.installDir);
  const ip = extractIpFromCidr(cfg.apIpCidr);
  return [
    {
      id: 'env-example',
      section: 'env',
      title: '.env.example',
      filename: '.env.example',
      targetPath: `${dir}/.env`,
      permissions: '0600',
      owner: `${cfg.linuxUser}:${cfg.linuxUser}`,
      language: 'env',
      summary: 'Template securizat pentru secretele Telegram, cheia API EdgeGuard și parametrii audio/port.',
      content: generateEnvExample(cfg),
    },
    {
      id: 'nmcli-ap',
      section: 'network',
      title: 'Configurare Wi-Fi AP (nmcli)',
      filename: 'setup_ap_nmcli.sh',
      targetPath: `${dir}/scripts/setup_ap_nmcli.sh`,
      permissions: '0755',
      owner: 'root:root',
      language: 'bash',
      summary: `Creează și activează profilul WPA2-AES '${cfg.apSsid}' pe ${cfg.apInterface}, canal ${cfg.apChannel}, IP ${cfg.apIpCidr}.`,
      content: generateNmcliScript(cfg),
    },
    {
      id: 'nm-dispatcher',
      section: 'network',
      title: 'Dispatcher Izolare wlan0 (nftables)',
      filename: '99-isolate-wlan0',
      targetPath: '/etc/NetworkManager/dispatcher.d/99-isolate-wlan0',
      permissions: '0755',
      owner: 'root:root',
      language: 'bash',
      summary: `Forțează net.ipv4.ip_forward=0 și DROP pe lanțul forward pentru ${cfg.apInterface}, păstrând ${ip}:${cfg.corePort} și eth0/usb0 neafectate.`,
      content: generateDispatcherScript(cfg),
    },
    {
      id: 'systemd-powersave',
      section: 'systemd',
      title: 'wlan0-powersave.service',
      filename: 'wlan0-powersave.service',
      targetPath: '/etc/systemd/system/wlan0-powersave.service',
      permissions: '0644',
      owner: 'root:root',
      language: 'ini',
      summary: `Dezactivează Wi-Fi power saving pe ${cfg.apInterface} la boot prin CAP_NET_ADMIN minim.`,
      content: generatePowersaveUnit(cfg),
    },
    {
      id: 'systemd-core',
      section: 'systemd',
      title: 'edge-core.service',
      filename: 'edge-core.service',
      targetPath: '/etc/systemd/system/edge-core.service',
      permissions: '0644',
      owner: 'root:root',
      language: 'ini',
      summary: `Pornește serverul Uvicorn (${cfg.uvicornTarget}) pe portul ${cfg.corePort} sub user non-root '${cfg.linuxUser}'.`,
      content: generateCoreUnit(cfg),
    },
    {
      id: 'systemd-vision',
      section: 'systemd',
      title: 'edge-vision.service',
      filename: 'edge-vision.service',
      targetPath: '/etc/systemd/system/edge-vision.service',
      permissions: '0644',
      owner: 'root:root',
      language: 'ini',
      summary: `Pornește pipeline-ul '${cfg.visionScript}' sub '${cfg.linuxUser}' cu grupuri hardware video/render.`,
      content: generateVisionUnit(cfg),
    },
    {
      id: 'start-kiosk',
      section: 'kiosk',
      title: 'start_kiosk.sh',
      filename: 'start_kiosk.sh',
      targetPath: `${dir}/start_kiosk.sh`,
      permissions: '0755',
      owner: `${cfg.linuxUser}:${cfg.linuxUser}`,
      language: 'bash',
      summary: `Wrapper Chromium Kiosk (${cfg.screenWidth}x${cfg.screenHeight}, Wayland): curăță Singleton*, așteaptă /health și setează sink-ul wpctl.`,
      content: generateKioskScript(cfg),
    },
  ];
}

export function generateStandaloneInstaller(cfg: Phase0Config): string {
  const dir = stripTrailingSlash(cfg.installDir);
  const envContent = generateEnvExample(cfg).trimEnd();
  const nmcliContent = generateNmcliScript(cfg).trimEnd();
  const dispatcherContent = generateDispatcherScript(cfg).trimEnd();
  const powersaveContent = generatePowersaveUnit(cfg).trimEnd();
  const coreContent = generateCoreUnit(cfg).trimEnd();
  const visionContent = generateVisionUnit(cfg).trimEnd();
  const kioskContent = generateKioskScript(cfg).trimEnd();

  return `#!/usr/bin/env bash
# EdgeGuard Faza 0 - Script Unic Idempotent de Instalare pe Raspberry Pi 4 (OS 64-bit Bookworm)
# Utilizare: sudo bash install_edgeguard_phase0.sh
set -euo pipefail

if [[ \${EUID} -ne 0 ]]; then
  echo "Eroare: rulează acest script cu sudo." >&2
  exit 1
fi

INSTALL_DIR=${shQuote(dir)}
LINUX_USER=${shQuote(cfg.linuxUser)}

echo "[1/6] Pregătire director \${INSTALL_DIR}..."
install -d -o "\${LINUX_USER}" -g "\${LINUX_USER}" -m 755 "\${INSTALL_DIR}" "\${INSTALL_DIR}/scripts"

echo "[2/6] Scriere .env.example și inițializare .env (fără suprascriere)..."
cat <<'__EDGE_ENV__' > "\${INSTALL_DIR}/.env.example"
${envContent}
__EDGE_ENV__
chown "\${LINUX_USER}:\${LINUX_USER}" "\${INSTALL_DIR}/.env.example"
chmod 644 "\${INSTALL_DIR}/.env.example"

if [[ ! -f "\${INSTALL_DIR}/.env" ]]; then
  install -o "\${LINUX_USER}" -g "\${LINUX_USER}" -m 600 "\${INSTALL_DIR}/.env.example" "\${INSTALL_DIR}/.env"
  echo "  -> Creat \${INSTALL_DIR}/.env (completează TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, EDGE_API_KEY)."
fi

echo "[3/6] Instalare NetworkManager dispatcher 99-isolate-wlan0..."
cat <<'__EDGE_DISPATCHER__' > /etc/NetworkManager/dispatcher.d/99-isolate-wlan0
${dispatcherContent}
__EDGE_DISPATCHER__
chown root:root /etc/NetworkManager/dispatcher.d/99-isolate-wlan0
chmod 755 /etc/NetworkManager/dispatcher.d/99-isolate-wlan0

echo "[4/6] Configurare Wi-Fi Access Point (${cfg.apSsid}) prin nmcli..."
cat <<'__EDGE_NMCLI__' > "\${INSTALL_DIR}/scripts/setup_ap_nmcli.sh"
${nmcliContent}
__EDGE_NMCLI__
chown root:root "\${INSTALL_DIR}/scripts/setup_ap_nmcli.sh"
chmod 755 "\${INSTALL_DIR}/scripts/setup_ap_nmcli.sh"
bash "\${INSTALL_DIR}/scripts/setup_ap_nmcli.sh"

echo "[5/6] Instalare unități systemd..."
cat <<'__EDGE_POWERSAVE__' > /etc/systemd/system/wlan0-powersave.service
${powersaveContent}
__EDGE_POWERSAVE__

cat <<'__EDGE_CORE__' > /etc/systemd/system/edge-core.service
${coreContent}
__EDGE_CORE__

cat <<'__EDGE_VISION__' > /etc/systemd/system/edge-vision.service
${visionContent}
__EDGE_VISION__

chmod 644 /etc/systemd/system/wlan0-powersave.service /etc/systemd/system/edge-core.service /etc/systemd/system/edge-vision.service
systemctl daemon-reload
systemctl enable --now wlan0-powersave.service
systemctl enable edge-core.service edge-vision.service

echo "[6/6] Instalare wrapper Kiosk 7\\" (Wayland + wpctl)..."
cat <<'__EDGE_KIOSK__' > "\${INSTALL_DIR}/start_kiosk.sh"
${kioskContent}
__EDGE_KIOSK__
chown "\${LINUX_USER}:\${LINUX_USER}" "\${INSTALL_DIR}/start_kiosk.sh"
chmod 755 "\${INSTALL_DIR}/start_kiosk.sh"

# Autostart Wayland (labwc pe Raspberry Pi OS Bookworm)
LABWC_DIR="/home/\${LINUX_USER}/.config/labwc"
if [[ -d "/home/\${LINUX_USER}" ]]; then
  install -d -o "\${LINUX_USER}" -g "\${LINUX_USER}" -m 755 "\${LABWC_DIR}"
  if ! grep -Fq "\${INSTALL_DIR}/start_kiosk.sh" "\${LABWC_DIR}/autostart" 2>/dev/null; then
    printf '%s &\\n' "\${INSTALL_DIR}/start_kiosk.sh" >> "\${LABWC_DIR}/autostart"
    chown "\${LINUX_USER}:\${LINUX_USER}" "\${LABWC_DIR}/autostart"
    chmod 755 "\${LABWC_DIR}/autostart"
  fi
fi

echo ""
echo "Instalare Faza 0 finalizată."
echo "Pași următori:"
echo "  1. Editează secretele: sudo nano \${INSTALL_DIR}/.env"
echo "  2. Pornește serviciile: sudo systemctl restart edge-core.service edge-vision.service"
`;
}

export function getVerificationSteps(cfg: Phase0Config): VerificationStep[] {
  const ip = extractIpFromCidr(cfg.apIpCidr);
  return [
    {
      id: 'check-ap',
      title: 'Profil Wi-Fi AP activ și IP static asignat',
      command: `nmcli -f GENERAL.STATE,IP4.ADDRESS con show ${shQuote(cfg.apSsid)}`,
      expected: `activated și ${cfg.apIpCidr}`,
    },
    {
      id: 'check-ip-forward',
      title: 'IPv4 forwarding dezactivat în kernel',
      command: 'sysctl net.ipv4.ip_forward',
      expected: 'net.ipv4.ip_forward = 0',
    },
    {
      id: 'check-nft',
      title: 'Tabela nftables blochează FORWARD doar din wlan0',
      command: 'sudo nft list table inet edgeguard_isolate',
      expected: `chain forward { ... iifname "${cfg.apInterface}" drop }`,
    },
    {
      id: 'check-powersave',
      title: 'Wi-Fi power saving dezactivat pe interfața AP',
      command: `iw dev ${cfg.apInterface} get power_save`,
      expected: 'Power save: off',
    },
    {
      id: 'check-services',
      title: 'Unitățile systemd rulează fără erori',
      command: 'systemctl status wlan0-powersave.service edge-core.service edge-vision.service --no-pager',
      expected: 'active (exited) pentru powersave; active (running) pentru core și vision',
    },
    {
      id: 'check-health',
      title: 'Endpoint-ul local /health răspunde pe loopback și pe AP',
      command: `curl -fsS ${cfg.healthUrl} && curl -fsS http://${ip}:${cfg.corePort}/health`,
      expected: 'HTTP 200 OK pe ambele adrese (127.0.0.1 și IP-ul AP)',
    },
    {
      id: 'check-wpctl',
      title: 'PipeWire / WirePlumber expune sink-ul audio dorit',
      command: 'wpctl status',
      expected: 'Sink-ul dorit marcat cu * (default) și volum activ (ne-muted)',
    },
  ];
}
