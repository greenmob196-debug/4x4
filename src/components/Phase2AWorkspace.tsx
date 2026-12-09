import { useMemo, useState } from 'react';
import hubPyRaw from '../../hub.py?raw';
import apiPyRaw from '../../edgeguard/api.py?raw';
import configPyRaw from '../../edgeguard/config.py?raw';
import modelsPyRaw from '../../edgeguard/models.py?raw';
import rulesPyRaw from '../../edgeguard/rules.py?raw';
import storePyRaw from '../../edgeguard/store.py?raw';
import workersPyRaw from '../../edgeguard/workers.py?raw';
import { CodeViewer } from './CodeViewer';

export const HUB_PY_RAW = hubPyRaw;

type CoreModuleId = 'hub' | 'api' | 'rules' | 'store' | 'workers' | 'models' | 'config';

const CORE_MODULES: Record<
  CoreModuleId,
  {
    label: string;
    title: string;
    filename: string;
    targetPath: string;
    summary: string;
    content: string;
  }
> = {
  hub: {
    label: 'hub.py (shim)',
    title: 'hub.py — Shim compatibil (`uvicorn hub:app`)',
    filename: 'hub.py',
    targetPath: '/opt/edge_guard/hub.py',
    summary:
      'Re-exportă edgeguard.api.app și simbolurile pachetului pentru edge-core.service: /opt/edge_guard/venv/bin/python -m uvicorn hub:app --host "${EDGE_HOST:-0.0.0.0}" --port "${EDGE_PORT:-8000}"',
    content: hubPyRaw,
  },
  api: {
    label: 'edgeguard/api.py',
    title: 'edgeguard/api.py — FastAPI App, Lifespan, Middleware & Rute',
    filename: 'api.py',
    targetPath: '/opt/edge_guard/edgeguard/api.py',
    summary:
      'Aplicația FastAPI, middleware-ul strict IP + X-API-Key, rutele HTTP (/api/*, /health, GET /) și endpoint-ul WebSocket /ws.',
    content: apiPyRaw,
  },
  rules: {
    label: 'edgeguard/rules.py',
    title: 'edgeguard/rules.py — EdgeGuardHub (Reguli, CareLedger, Calibrare)',
    filename: 'rules.py',
    targetPath: '/opt/edge_guard/edgeguard/rules.py',
    summary:
      'Motorul de reguli (gaz cu histerezis + cooldown, PIR+RFID, ROI vision), CareLedger RFID, acknowledge, calibrare MQ-2 și persistență atomică runtime_state.json.',
    content: rulesPyRaw,
  },
  store: {
    label: 'edgeguard/store.py',
    title: 'edgeguard/store.py — SQLiteStore (WAL + Fallback SD + Outbox)',
    filename: 'store.py',
    targetPath: '/opt/edge_guard/edgeguard/store.py',
    summary:
      'Persistență SQLite WAL cu threading.Lock + BEGIN IMMEDIATE prin asyncio.to_thread, 3 retry-uri pe /mnt/ssd, fallback SD și coadă alert_outbox.',
    content: storePyRaw,
  },
  workers: {
    label: 'edgeguard/workers.py',
    title: 'edgeguard/workers.py — Watchdog, Net Probe & Telegram Outbox',
    filename: 'workers.py',
    targetPath: '/opt/edge_guard/edgeguard/workers.py',
    summary:
      'Bucle asincrone de fundal: Watchdog nod hardware (stale/offline) + inactivitate, Active Net Probe (1.1.1.1:443) și worker Telegram cu backoff exponențial.',
    content: workersPyRaw,
  },
  models: {
    label: 'edgeguard/models.py',
    title: 'edgeguard/models.py — Modele Pydantic (Contract Faza 1)',
    filename: 'models.py',
    targetPath: '/opt/edge_guard/edgeguard/models.py',
    summary:
      'Scheme Pydantic v2 cu extra="forbid" pentru /api/telemetry, /api/vision și rutele de control.',
    content: modelsPyRaw,
  },
  config: {
    label: 'edgeguard/config.py',
    title: 'edgeguard/config.py — Mediu, Constante & Helper-e Securitate',
    filename: 'config.py',
    targetPath: '/opt/edge_guard/edgeguard/config.py',
    summary:
      'Încărcare .env, căi runtime, constante implicite, verificare IP/X-API-Key constant-time și protecția is_safe_snapshot_path.',
    content: configPyRaw,
  },
};

const ROUTE_ACCESS_MATRIX = [
  {
    route: 'GET / · WS /ws',
    allowIp: '127.0.0.1 / ::1',
    auth: 'Doar localhost (altfel 403 / close 1008)',
    purpose:
      'Servește kiosk/index.html (override EDGE_INDEX_HTML; index.html din rădăcină este blocat) și stream-ul live WebSocket.',
  },
  {
    route: 'POST /api/acknowledge',
    allowIp: '127.0.0.1 / ::1',
    auth: 'Doar localhost (403)',
    purpose: 'Oprește alerta activă + releul; în Demo Mode resetează și cooldown-urile.',
  },
  {
    route: 'POST /api/calibrate_mq',
    allowIp: '127.0.0.1 / ::1',
    auth: 'Doar localhost (403)',
    purpose:
      'Setează dinamic gas_threshold = min(1023, gas_raw + 150) per profil și persistă în runtime_state.json.',
  },
  {
    route: 'POST /api/profile · /api/demo_mode · /api/policy',
    allowIp: '127.0.0.1 / ::1',
    auth: 'Doar localhost (403)',
    purpose:
      'Comutare profil, Demo Mode (15s/12s) și alert_media_policy (persistate atomic în runtime_state.json).',
  },
  {
    route: 'POST /api/telemetry',
    allowIp: '192.168.4.0/24 sau 127.0.0.1',
    auth: 'X-API-Key (constant-time) · 401/403',
    purpose: 'Ingest senzori Mega 2560 + CareLedger RFID -> HTTP 200 {ok, alarm, relay}.',
  },
  {
    route: 'POST /api/vision',
    allowIp: '127.0.0.1 / ::1',
    auth: 'X-API-Key (constant-time) · 401/403',
    purpose: 'Evenimente ROI de la edge-vision.service -> regulă vision_roi_alert.',
  },
  {
    route: 'GET /health',
    allowIp: 'Local / Kiosk Watchdog',
    auth: 'Readiness check (fără secrete)',
    purpose: 'Expune ok, storage_mode (ssd / sd_fallback), active_profile, node_status.',
  },
];

const SUBSYSTEMS = [
  {
    name: 'SQLite WAL + Fallback',
    spec: 'journal_mode=WAL · busy_timeout=5000 · synchronous=NORMAL · threading.Lock + BEGIN IMMEDIATE via asyncio.to_thread. 3 retry-uri la 1s pe /mnt/ssd/events.db, fallback automat /var/lib/edge_guard/events.db.',
  },
  {
    name: 'Persistență Runtime (runtime_state.json)',
    spec: 'Salvare atomică (fișier temporar + os.replace) în /var/lib/edge_guard/runtime_state.json (override EDGE_STATE_PATH) pentru active_profile, demo_mode, telegram_enabled, alert_media_policy și gas_threshold_override; se încarcă peste profiles.json fără a modifica fișierul versionat.',
  },
  {
    name: 'Watchdog Nod Hardware',
    spec: 'time.monotonic() — 25s normal / 12s Demo Mode (citite din profiles.json), cu stare intermediară stale la 50% din timeout (fără alertă) și alerte edge-triggered (ONLINE -> OFFLINE și RECOVERED).',
  },
  {
    name: 'Active Net Probe (fără DNS)',
    spec: 'La 3s: asyncio.open_connection("1.1.1.1", 443), timeout 1.5s. Tranziția OFFLINE -> ONLINE setează net_online_event și trezește instant worker-ul outbox.',
  },
  {
    name: 'Worker alert_outbox (Telegram)',
    spec: 'httpx.AsyncClient (connect=2.0, read=3.0) cu backoff exponențial real (next_attempt_at, bază outbox_retry_backoff_sec=30s, max outbox_max_retries=5 din profiles.json). Trimite sendMessage / sendPhoto cu fallback text-only la FileNotFoundError; marchează 4xx (exceptând 429) ca failed.',
  },
  {
    name: 'Snapshot Non-Blocant',
    spec: 'La declanșarea alertelor pornește task async POST http://127.0.0.1:8001/snapshot (timeout 2s) fără a întârzia HTTP 200 al /api/telemetry.',
  },
];

export function Phase2AWorkspace() {
  const [selectedModule, setSelectedModule] = useState<CoreModuleId>('api');

  const activeArtifact = useMemo(() => {
    const mod = CORE_MODULES[selectedModule];
    return {
      id: `core-${selectedModule}`,
      section: 'deploy' as const,
      title: mod.title,
      filename: mod.filename,
      targetPath: mod.targetPath,
      permissions: '0644',
      owner: 'pi:pi',
      language: 'bash' as const,
      summary: mod.summary,
      content: mod.content,
    };
  }, [selectedModule]);

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="font-display text-base font-semibold text-slate-950">
            Matrice Middleware &amp; Control Acces (edgeguard/api.py)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Verificare directă pe IP-ul conexiunii TCP (fără încredere în X-Forwarded-For) și comparare constant-time pentru X-API-Key.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <th className="py-3 px-4 font-medium">Rută</th>
                <th className="py-3 px-4 font-medium">IP Permis</th>
                <th className="py-3 px-4 font-medium">Autentificare</th>
                <th className="py-3 px-4 font-medium">Rol</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {ROUTE_ACCESS_MATRIX.map((row) => (
                <tr key={row.route} className="hover:bg-slate-50/60">
                  <td className="py-3 px-4 font-mono font-medium text-slate-950 whitespace-nowrap">
                    {row.route}
                  </td>
                  <td className="py-3 px-4 font-mono text-[#1D4ED8] whitespace-nowrap">
                    {row.allowIp}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">{row.auth}</td>
                  <td className="py-3 px-4 text-slate-600">{row.purpose}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <h2 className="font-display text-sm font-semibold text-slate-950">
          Subsisteme Asincrone &amp; Persistență
        </h2>
        <div className="divide-y divide-slate-100">
          {SUBSYSTEMS.map((item) => (
            <div key={item.name} className="py-2.5 flex flex-col sm:flex-row gap-1 sm:gap-5 text-xs">
              <span className="font-semibold text-slate-900 sm:w-52 shrink-0">{item.name}</span>
              <span className="text-slate-600 leading-relaxed">{item.spec}</span>
            </div>
          ))}
        </div>
      </section>

      <div className="space-y-3">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {(Object.keys(CORE_MODULES) as CoreModuleId[]).map((modId) => (
            <button
              key={modId}
              type="button"
              onClick={() => setSelectedModule(modId)}
              className={`px-3 py-1.5 text-xs font-mono font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedModule === modId
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              {CORE_MODULES[modId].label}
            </button>
          ))}
        </div>

        <CodeViewer artifact={activeArtifact} />
      </div>
    </div>
  );
}
