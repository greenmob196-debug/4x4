import { useCallback, useMemo, useState } from 'react';
import {
  AlertCircle,
  Braces,
  Camera,
  Check,
  CircuitBoard,
  Copy,
  Cpu,
  Download,
  FileKey2,
  Monitor,
  Microchip,
  PlaySquare,
  RotateCcw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Wifi,
} from 'lucide-react';
import {
  DEFAULT_CONFIG,
  extractIpFromCidr,
  generateAllArtifacts,
  generateStandaloneInstaller,
  getVerificationSteps,
  validateConfig,
  type Phase0Config,
  type SectionId,
} from './infraGenerator';
import { PHASE1_RAW_FILES, type Phase1SectionId } from './phase1Data';
import { CodeViewer, triggerTextDownload } from './components/CodeViewer';
import { ConfigPanel } from './components/ConfigPanel';
import { Phase1Workspace } from './components/Phase1Workspace';
import { HUB_PY_RAW, Phase2AWorkspace } from './components/Phase2AWorkspace';
import { KIOSK_INDEX_HTML_RAW, Phase2BWorkspace } from './components/Phase2BWorkspace';
import { Phase3Workspace, VISION_PY_RAW } from './components/Phase3Workspace';
import { NODE_MEGA_INO_RAW, Phase4Workspace } from './components/Phase4Workspace';
import {
  Phase5Workspace,
  SERIAL_BRIDGE_PY_RAW,
  VERIFY_DEMO_SH_RAW,
} from './components/Phase5Workspace';

type ActiveSection =
  | SectionId
  | Phase1SectionId
  | 'p2a-hub'
  | 'p2b-kiosk'
  | 'p3-vision'
  | 'p4-mega'
  | 'p5-qa';

const CONFIG_STORAGE_KEY = 'edgeguard_phase0_config_v1';
const CHECKLIST_STORAGE_KEY = 'edgeguard_phase0_checklist_v1';

interface NavSection {
  id: ActiveSection;
  phase: 'Faza 0' | 'Faza 1' | 'Faza 2A' | 'Faza 2B' | 'Faza 3' | 'Faza 4' | 'Faza 5';
  label: string;
  breadcrumb: string;
  headline: string;
  description: string;
  icon: typeof FileKey2;
}

const PHASE0_SECTIONS: NavSection[] = [
  {
    id: 'env',
    phase: 'Faza 0',
    label: 'Mediu & Secrete',
    breadcrumb: 'Mediu & Secrete',
    headline: 'Template Variabile de Mediu (.env.example)',
    description:
      'Definește structura fișierului /opt/edge_guard/.env pentru cheile Telegram, autentificarea API și parametrii audio/rețea, fără secrete hardcodate.',
    icon: FileKey2,
  },
  {
    id: 'network',
    phase: 'Faza 0',
    label: 'Wi-Fi AP & Izolare',
    breadcrumb: 'Wi-Fi AP & Izolare',
    headline: 'Access Point nmcli și Dispatcher nftables',
    description:
      'Configurează wlan0 ca Access Point WPA2-AES cu IP static și DHCP local, apoi forțează ip_forward=0 și DROP pe lanțul forward fără a afecta eth0/usb0 sau accesul local la portul core.',
    icon: Wifi,
  },
  {
    id: 'systemd',
    phase: 'Faza 0',
    label: 'Servicii Systemd',
    breadcrumb: 'Servicii Systemd',
    headline: 'Unități Systemd Least-Privilege',
    description:
      'Trei servicii coordonate la boot: dezactivare Wi-Fi power saving pe wlan0, API Uvicorn și pipeline-ul Vision sub utilizatorul non-root configurat.',
    icon: Cpu,
  },
  {
    id: 'kiosk',
    phase: 'Faza 0',
    label: 'Kiosk 7" Wayland',
    breadcrumb: 'Kiosk 7" Wayland',
    headline: 'Wrapper Chromium Kiosk 800×480',
    description:
      'Curăță fișierele Singleton*, așteaptă disponibilitatea /health, forțează sink-ul audio PipeWire prin wpctl și pornește Chromium nativ pe Wayland.',
    icon: Monitor,
  },
  {
    id: 'deploy',
    phase: 'Faza 0',
    label: 'Instalare & Verificare',
    breadcrumb: 'Instalare & Verificare',
    headline: 'Script Unic de Provisionare și Checklist RPi 4',
    description:
      'Script bash autoportant care scrie toate artefactele cu permisiunile corecte și lista interactivă de comenzi de audit pe Raspberry Pi OS 64-bit.',
    icon: Terminal,
  },
];

const PHASE1_SECTIONS: NavSection[] = [
  {
    id: 'p1-contracts',
    phase: 'Faza 1',
    label: 'Contracte JSON & WS',
    breadcrumb: 'Contracte JSON & WS',
    headline: 'Contract API & WebSocket (/api/telemetry, /api/vision, /ws)',
    description:
      'Scheme JSON stricte, tipuri și exemple de payload pentru telemetria Arduino Mega, evenimentele ROI de viziune și snapshot-ul WebSocket către interfața kiosk.',
    icon: Braces,
  },
  {
    id: 'p1-pinout',
    phase: 'Faza 1',
    label: 'Pinout Mega + OSOYOO',
    breadcrumb: 'Pinout Mega + OSOYOO',
    headline: 'Harta de Pini Arduino Mega 2560 + OSOYOO MEGA-IoT Shield',
    description:
      'Alocare completă fără conflicte pentru ESP-12S (Serial1 D18/D19), header-ul dedicat RFID (SPI D50–D52, SS D48, RST D49), PIR pe interrupt hardware D2, MQ-2 pe A0, DHT11 pe D22 și Releu pe D6.',
    icon: CircuitBoard,
  },
  {
    id: 'p1-profiles',
    phase: 'Faza 1',
    label: 'Profiluri (profiles.json)',
    breadcrumb: 'Profiluri (profiles.json)',
    headline: 'Scenarii Senior, Child & Caregiver + Demo Multiplier',
    description:
      'Cele 4 reguli fixe cu cooldown_seconds individual, directorul RFID mapat pe roluri, politica notifications.alert_media_policy metadata_only și pragurile demo (15s inactivitate / 12s watchdog).',
    icon: SlidersHorizontal,
  },
  {
    id: 'p1-simulator',
    phase: 'Faza 1',
    label: 'Simulator (sim_node.py)',
    breadcrumb: 'Simulator (sim_node.py)',
    headline: 'Simulator CLI Interactiv & Sandbox Telemetrie',
    description:
      'Script Python 3 stdlib care citește EDGE_API_KEY din .env și simulează heartbeat, spike gaz MQ-2, PIR, scanări RFID și cădere nod, plus evaluare live în browser.',
    icon: PlaySquare,
  },
];

const PHASE2_SECTIONS: NavSection[] = [
  {
    id: 'p2b-kiosk',
    phase: 'Faza 2B',
    label: 'Kiosk UI (kiosk/index.html)',
    breadcrumb: 'Kiosk UI (kiosk/index.html)',
    headline: 'Interfață Touch 7" 800×480 (HTML/CSS/JS Inline, Zero CDN)',
    description:
      'Interfață compactă fără scroll vertical pentru Chromium --kiosk: WebSocket /ws cu reconnect 2s, butoane ≥ 48px, sirenă Web Audio API cu ACKNOWLEDGE, calibrare MQ (+150), profiluri, stare NOD STALE și evenimente SQLite live.',
    icon: Monitor,
  },
  {
    id: 'p2a-hub',
    phase: 'Faza 2A',
    label: 'Backend Core (hub.py)',
    breadcrumb: 'Backend Core (hub.py)',
    headline: 'EdgeGuard Core Hub (FastAPI + SQLite WAL + Rule Engine)',
    description:
      'Server complet FastAPI cu SQLite WAL pe /mnt/ssd (fallback automat SD), persistență atomică runtime_state.json, middleware strict IP + X-API-Key, CareLedger RFID, Watchdog 25s/12s cu stare stale, Active Net Probe și worker Telegram alert_outbox cu backoff exponențial.',
    icon: Server,
  },
];

const PHASE3_SECTIONS: NavSection[] = [
  {
    id: 'p3-vision',
    phase: 'Faza 3',
    label: 'Vision CSI (vision.py)',
    breadcrumb: 'Vision CSI (vision.py)',
    headline: 'EdgeGuard Vision Pipeline & Snapshot Micro-Server (vision.py)',
    description:
      'Proces separat de hub.py pentru Raspberry Pi Camera v2 (640×360 RGB888, 3–5 FPS): detecție mișcare ROI prin frame differencing în RAM (person_present derivat din mișcare, fără clasificator ML), raportare non-blocantă către /api/vision și micro-server 127.0.0.1:8001/snapshot cu rotație 200 JPG.',
    icon: Camera,
  },
];

const PHASE4_SECTIONS: NavSection[] = [
  {
    id: 'p4-mega',
    phase: 'Faza 4',
    label: 'Firmware Mega (.ino)',
    breadcrumb: 'Firmware Mega (.ino)',
    headline: 'Arduino Mega 2560 + OSOYOO MEGA-IoT Firmware (node_mega.ino)',
    description:
      'Firmware zero-String cu WiFiEsp pe Serial1 (DHCP), Plan B USE_SERIAL_FALLBACK, ISR PIR pe D2, DHT11 cu isnan(), RC522 1 MHz SPI + PCD_Init() la 30s, warm-up 90s MQ-2 și latch până la HTTP 200.',
    icon: Microchip,
  },
];

const PHASE5_SECTIONS: NavSection[] = [
  {
    id: 'p5-qa',
    phase: 'Faza 5',
    label: 'Plan B & QA Demo',
    breadcrumb: 'Plan B & QA Demo',
    headline: 'Plan B USB Serial Bridge (serial_bridge.py) & Audit Pre-Juriu (verify_demo.sh)',
    description:
      'Punte USB Serial rezilientă la deconectare pe /dev/ttyACM0 (115200 baud) către /api/telemetry cu comanda RELAY:1/0 înapoi și script de verificare automată RPi 4 înainte de juriu.',
    icon: ShieldCheck,
  },
];

const ALL_SECTIONS = [
  ...PHASE5_SECTIONS,
  ...PHASE4_SECTIONS,
  ...PHASE3_SECTIONS,
  ...PHASE2_SECTIONS,
  ...PHASE1_SECTIONS,
  ...PHASE0_SECTIONS,
];

function isPhase1Section(id: ActiveSection): id is Phase1SectionId {
  return id.startsWith('p1-');
}

function loadSavedConfig(): Phase0Config {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_CONFIG;
    const parsed = JSON.parse(raw) as Partial<Phase0Config>;
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch {
    return DEFAULT_CONFIG;
  }
}

function loadChecklist(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(CHECKLIST_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, boolean>;
  } catch {
    return {};
  }
}

export default function App() {
  const [section, setSection] = useState<ActiveSection>('p5-qa');
  const [config, setConfig] = useState<Phase0Config>(() => loadSavedConfig());
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>(() => loadChecklist());
  const [copiedStepId, setCopiedStepId] = useState<string | null>(null);

  const issues = useMemo(() => validateConfig(config), [config]);
  const errorCount = useMemo(
    () => issues.filter((issue) => issue.severity === 'error').length,
    [issues]
  );

  const artifacts = useMemo(() => generateAllArtifacts(config), [config]);
  const sectionArtifacts = useMemo(
    () => artifacts.filter((artifact) => artifact.section === section),
    [artifacts, section]
  );
  const standaloneInstaller = useMemo(() => generateStandaloneInstaller(config), [config]);
  const verificationSteps = useMemo(() => getVerificationSteps(config), [config]);

  const handleConfigChange = useCallback(
    <K extends keyof Phase0Config>(key: K, value: Phase0Config[K]) => {
      setConfig((prev) => {
        const next = { ...prev, [key]: value };
        try {
          localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage restrictions
        }
        return next;
      });
    },
    []
  );

  const handleReset = useCallback(() => {
    setConfig(DEFAULT_CONFIG);
    try {
      localStorage.removeItem(CONFIG_STORAGE_KEY);
    } catch {
      // Ignore storage restrictions
    }
  }, []);

  const toggleChecklistStep = useCallback((id: string) => {
    setCheckedSteps((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage restrictions
      }
      return next;
    });
  }, []);

  const copyCommand = useCallback(async (id: string, cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = cmd;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedStepId(id);
    window.setTimeout(() => setCopiedStepId(null), 1600);
  }, []);

  const activeNav = ALL_SECTIONS.find((item) => item.id === section) ?? PHASE5_SECTIONS[0];
  const completedChecks = verificationSteps.filter((s) => checkedSteps[s.id]).length;
  const apIp = extractIpFromCidr(config.apIpCidr);
  const inPhase1 = isPhase1Section(section);
  const inPhase2A = section === 'p2a-hub';
  const inPhase2B = section === 'p2b-kiosk';
  const inPhase3 = section === 'p3-vision';
  const inPhase4 = section === 'p4-mega';
  const inPhase5 = section === 'p5-qa';

  const installerArtifact = useMemo(
    () => ({
      id: 'install-phase0',
      section: 'deploy' as SectionId,
      title: 'install_edgeguard_phase0.sh',
      filename: 'install_edgeguard_phase0.sh',
      targetPath: `${config.installDir.replace(/\/+$/, '')}/install_edgeguard_phase0.sh`,
      permissions: '0755',
      owner: 'root:root',
      language: 'bash' as const,
      summary:
        'Validează AP_PASS din mediu/.env (fără parolă hardcodată), face deploy aplicație + venv --system-site-packages (deploy_app.sh), activează AP-ul izolat, înregistrează unitățile systemd și configurează autostart-ul Wayland (labwc + fallback wayfire.ini).',
      content: standaloneInstaller,
    }),
    [config.installDir, standaloneInstaller]
  );

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[#F8FAFC] text-[#0F172A]">
      {/* Fixed 260px Sidebar Navigation */}
      <aside className="w-full lg:w-[260px] lg:min-h-screen shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col">
        <div className="h-16 px-5 border-b border-slate-200 flex items-center justify-between">
          <span className="font-display text-lg font-bold tracking-tight text-slate-950 whitespace-nowrap shrink-0">
            EdgeGuard
          </span>
          <span className="text-xs font-mono text-slate-500 tabular-nums whitespace-nowrap shrink-0">
            RPi 4 · Mega
          </span>
        </div>

        <nav
          aria-label="Navigare artefacte EdgeGuard"
          className="p-3 flex lg:flex-col gap-4 overflow-x-auto lg:overflow-visible flex-1"
        >
          <div className="flex lg:flex-col gap-1 shrink-0">
            <div className="hidden lg:block px-3 pt-1 pb-1.5 text-[11px] font-semibold text-slate-400">
              Faza 5 · Plan B &amp; QA
            </div>
            {PHASE5_SECTIONS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
                    active
                      ? 'bg-[#1D4ED8]/8 text-[#1D4ED8]'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="hidden lg:block h-px bg-slate-200 mx-2" />

          <div className="flex lg:flex-col gap-1 shrink-0">
            <div className="hidden lg:block px-3 pt-1 pb-1.5 text-[11px] font-semibold text-slate-400">
              Faza 4 · Firmware Nod
            </div>
            {PHASE4_SECTIONS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
                    active
                      ? 'bg-[#1D4ED8]/8 text-[#1D4ED8]'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="hidden lg:block h-px bg-slate-200 mx-2" />

          <div className="flex lg:flex-col gap-1 shrink-0">
            <div className="hidden lg:block px-3 pt-1 pb-1.5 text-[11px] font-semibold text-slate-400">
              Faza 3 · Vision Pipeline
            </div>
            {PHASE3_SECTIONS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
                    active
                      ? 'bg-[#1D4ED8]/8 text-[#1D4ED8]'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="hidden lg:block h-px bg-slate-200 mx-2" />

          <div className="flex lg:flex-col gap-1 shrink-0">
            <div className="hidden lg:block px-3 pt-1 pb-1.5 text-[11px] font-semibold text-slate-400">
              Faza 2 · Core &amp; Kiosk UI
            </div>
            {PHASE2_SECTIONS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
                    active
                      ? 'bg-[#1D4ED8]/8 text-[#1D4ED8]'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="hidden lg:block h-px bg-slate-200 mx-2" />

          <div className="flex lg:flex-col gap-1 shrink-0">
            <div className="hidden lg:block px-3 pt-1 pb-1.5 text-[11px] font-semibold text-slate-400">
              Faza 1 · Contract &amp; Simulator
            </div>
            {PHASE1_SECTIONS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
                    active
                      ? 'bg-[#1D4ED8]/8 text-[#1D4ED8]'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="hidden lg:block h-px bg-slate-200 mx-2" />

          <div className="flex lg:flex-col gap-1 shrink-0">
            <div className="hidden lg:block px-3 pt-1 pb-1.5 text-[11px] font-semibold text-slate-400">
              Faza 0 · Infrastructură RPi 4
            </div>
            {PHASE0_SECTIONS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              const count =
                item.id === 'deploy'
                  ? `${completedChecks}/${verificationSteps.length}`
                  : String(artifacts.filter((a) => a.section === item.id).length);

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
                    active
                      ? 'bg-[#1D4ED8]/8 text-[#1D4ED8]'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                  <span className="font-mono text-xs tabular-nums opacity-75">{count}</span>
                </button>
              );
            })}
          </div>
        </nav>

        <div className="hidden lg:block p-5 border-t border-slate-200 space-y-2 text-xs text-slate-500">
          <div className="flex items-center justify-between font-mono tabular-nums">
            <span>AP Local</span>
            <span className="text-slate-800">
              {apIp}:{config.corePort}
            </span>
          </div>
          <div className="flex items-center justify-between font-mono tabular-nums">
            <span>Nod Hardware</span>
            <span className="text-slate-800">Mega 2560 + ESP</span>
          </div>
          <div className="flex items-center justify-between font-mono tabular-nums">
            <span>Kiosk</span>
            <span className="text-slate-800">
              {config.screenWidth}×{config.screenHeight} · Wayland
            </span>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on left + at most 2 action buttons on right */}
        <header className="h-16 px-6 bg-white border-b border-slate-200 flex items-center justify-between gap-6">
          <div className="flex items-center gap-2 text-sm text-slate-500 min-w-0 truncate">
            <span className="whitespace-nowrap">EdgeGuard</span>
            <span aria-hidden="true">/</span>
            <span className="whitespace-nowrap">{activeNav.phase}</span>
            <span aria-hidden="true">/</span>
            <span className="font-medium text-slate-950 truncate">{activeNav.breadcrumb}</span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {inPhase5 ? (
              <>
                <button
                  type="button"
                  onClick={() => triggerTextDownload('serial_bridge.py', SERIAL_BRIDGE_PY_RAW)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>serial_bridge.py</span>
                </button>
                <button
                  type="button"
                  onClick={() => triggerTextDownload('verify_demo.sh', VERIFY_DEMO_SH_RAW)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1D4ED8]"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Descarcă verify_demo.sh</span>
                </button>
              </>
            ) : inPhase4 ? (
              <button
                type="button"
                onClick={() => triggerTextDownload('node_mega.ino', NODE_MEGA_INO_RAW)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1D4ED8]"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descarcă node_mega.ino</span>
              </button>
            ) : inPhase3 ? (
              <button
                type="button"
                onClick={() => triggerTextDownload('vision.py', VISION_PY_RAW)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1D4ED8]"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descarcă vision.py</span>
              </button>
            ) : inPhase2B ? (
              <button
                type="button"
                onClick={() => triggerTextDownload('index.html', KIOSK_INDEX_HTML_RAW)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1D4ED8]"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descarcă index.html</span>
              </button>
            ) : inPhase2A ? (
              <button
                type="button"
                onClick={() => triggerTextDownload('hub.py', HUB_PY_RAW)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1D4ED8]"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descarcă hub.py</span>
              </button>
            ) : inPhase1 ? (
              <>
                <button
                  type="button"
                  onClick={() => triggerTextDownload('profiles.json', PHASE1_RAW_FILES.profiles)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>profiles.json</span>
                </button>
                <button
                  type="button"
                  onClick={() => triggerTextDownload('sim_node.py', PHASE1_RAW_FILES.simNode)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1D4ED8]"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Descarcă sim_node.py</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Resetează</span>
                </button>

                <button
                  type="button"
                  disabled={errorCount > 0}
                  onClick={() =>
                    triggerTextDownload('install_edgeguard_phase0.sh', standaloneInstaller)
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-45 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1D4ED8]"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Descarcă pachet .sh</span>
                </button>
              </>
            )}
          </div>
        </header>

        {/* Main Workspace Viewport */}
        <main className="flex-1 p-6 lg:p-8 max-w-[1280px] w-full mx-auto space-y-6">
          <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-4">
            <div className="space-y-1.5 max-w-3xl">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950">
                {activeNav.headline}
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">{activeNav.description}</p>
            </div>

            {!inPhase1 && !inPhase2A && !inPhase2B && !inPhase3 && !inPhase4 && !inPhase5 && errorCount > 0 && (
              <div
                role="alert"
                className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-red-50 border border-red-200 text-xs font-medium text-[#DC2626] shrink-0"
              >
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>
                  {errorCount} {errorCount === 1 ? 'eroare de validare' : 'erori de validare'} · corectează parametrii înainte de export
                </span>
              </div>
            )}
          </div>

          {inPhase5 ? (
            <Phase5Workspace />
          ) : inPhase4 ? (
            <Phase4Workspace />
          ) : inPhase3 ? (
            <Phase3Workspace />
          ) : inPhase2B ? (
            <Phase2BWorkspace />
          ) : inPhase2A ? (
            <Phase2AWorkspace />
          ) : inPhase1 ? (
            <Phase1Workspace section={section} />
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              <div className="xl:col-span-8 space-y-6 min-w-0">
                {section !== 'deploy' ? (
                  <>
                    {sectionArtifacts.map((artifact) => (
                      <CodeViewer
                        key={artifact.id}
                        artifact={artifact}
                        disabledExport={errorCount > 0}
                      />
                    ))}

                    {section === 'network' && (
                      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                        <h2 className="font-display text-sm font-semibold text-slate-950">
                          Matricea de Izolare Rețea ({config.apInterface} vs eth0/usb0)
                        </h2>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs border-collapse">
                            <thead>
                              <tr className="border-b border-slate-200 text-slate-500">
                                <th className="py-2.5 pr-4 font-medium">Flux Trafic</th>
                                <th className="py-2.5 pr-4 font-medium">Hook / Mecanism</th>
                                <th className="py-2.5 font-medium">Acțiune</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 text-slate-700">
                              <tr>
                                <td className="py-2.5 pr-4 font-mono">
                                  {config.apInterface} → {apIp}:{config.corePort}
                                </td>
                                <td className="py-2.5 pr-4">INPUT local</td>
                                <td className="py-2.5 font-medium text-[#16A34A]">Permis (API &amp; UI)</td>
                              </tr>
                              <tr>
                                <td className="py-2.5 pr-4 font-mono">
                                  {config.apInterface} → eth0 / usb0
                                </td>
                                <td className="py-2.5 pr-4 font-mono">
                                  ip_forward=0 + nft forward
                                </td>
                                <td className="py-2.5 font-medium text-[#DC2626]">Blocat (DROP)</td>
                              </tr>
                              <tr>
                                <td className="py-2.5 pr-4 font-mono">RPi → eth0 / usb0</td>
                                <td className="py-2.5 pr-4">OUTPUT / INPUT uplink</td>
                                <td className="py-2.5 font-medium text-[#16A34A]">Neafectat</td>
                              </tr>
                            </tbody>
                          </table>
                        </div>
                      </section>
                    )}

                    {section === 'kiosk' && (
                      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-2.5">
                        <h2 className="font-display text-sm font-semibold text-slate-950">
                          Pornire automată pe Raspberry Pi OS Bookworm (Wayland / labwc)
                        </h2>
                        <p className="text-xs text-slate-600 leading-relaxed">
                          Adaugă linia de mai jos în{' '}
                          <code className="font-mono text-slate-900">
                            /home/{config.linuxUser}/.config/labwc/autostart
                          </code>{' '}
                          (sau folosește scriptul unic de instalare care o adaugă idempotent):
                        </p>
                        <div className="bg-[#0F172A] text-[#F1F5F9] rounded-lg px-4 py-3 font-mono text-xs overflow-x-auto">
                          {config.installDir.replace(/\/+$/, '')}/start_kiosk.sh &amp;
                        </div>
                      </section>
                    )}
                  </>
                ) : (
                  <>
                    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
                        <div>
                          <h2 className="font-display text-base font-semibold text-slate-950">
                            Checklist Verificare pe Raspberry Pi 4
                          </h2>
                          <p className="text-xs text-slate-500 mt-0.5">
                            Rulează comenzile după instalare pentru a confirma izolarea AP, serviciile și sink-ul wpctl.
                          </p>
                        </div>
                        <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums whitespace-nowrap shrink-0">
                          {completedChecks}/{verificationSteps.length} verificate
                        </span>
                      </div>

                      <div className="divide-y divide-slate-100">
                        {verificationSteps.map((step) => {
                          const isDone = Boolean(checkedSteps[step.id]);
                          const isCopied = copiedStepId === step.id;
                          return (
                            <div
                              key={step.id}
                              className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                            >
                              <label className="flex items-start gap-3 cursor-pointer flex-1 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={isDone}
                                  onChange={() => toggleChecklistStep(step.id)}
                                  className="mt-1 h-4 w-4 rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8] cursor-pointer"
                                />
                                <div className="space-y-1 min-w-0">
                                  <div
                                    className={`text-sm font-medium ${
                                      isDone ? 'line-through text-slate-400' : 'text-slate-900'
                                    }`}
                                  >
                                    {step.title}
                                  </div>
                                  <code className="block text-xs font-mono text-slate-700 bg-slate-100 px-2.5 py-1.5 rounded break-all">
                                    {step.command}
                                  </code>
                                  <p className="text-xs text-slate-500">
                                    Așteptat:{' '}
                                    <span className="font-mono text-slate-700">{step.expected}</span>
                                  </p>
                                </div>
                              </label>

                              <button
                                type="button"
                                onClick={() => copyCommand(step.id, step.command)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap shrink-0 self-start cursor-pointer"
                              >
                                {isCopied ? (
                                  <>
                                    <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                                    <span className="text-[#16A34A]">Copiat</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5" />
                                    <span>Copiază</span>
                                  </>
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </section>

                    <CodeViewer
                      artifact={installerArtifact}
                      disabledExport={errorCount > 0}
                    />
                  </>
                )}
              </div>

              <div className="xl:col-span-4 xl:sticky xl:top-6">
                <ConfigPanel
                  section={section}
                  config={config}
                  issues={issues}
                  onChange={handleConfigChange}
                />
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
