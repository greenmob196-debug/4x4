import hubPyRaw from '../../hub.py?raw';
import { CodeViewer } from './CodeViewer';

export const HUB_PY_RAW = hubPyRaw;

const ROUTE_ACCESS_MATRIX = [
  {
    route: 'GET / · WS /ws',
    allowIp: '127.0.0.1 / ::1',
    auth: 'Doar localhost (altfel 403 / close 1008)',
    purpose: 'Servește index.html Kiosk și stream-ul live WebSocket.',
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
    purpose: 'Setează dinamic gas_threshold = current_gas_raw + 150.',
  },
  {
    route: 'POST /api/profile · /api/demo_mode · /api/policy',
    allowIp: '127.0.0.1 / ::1',
    auth: 'Doar localhost (403)',
    purpose: 'Comutare profil, Demo Mode (15s/12s) și alert_media_policy.',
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
    name: 'Watchdog Nod Hardware',
    spec: 'time.monotonic() — 25s normal / 12s Demo Mode, edge-triggered (ONLINE -> OFFLINE și RECOVERED).',
  },
  {
    name: 'Active Net Probe (fără DNS)',
    spec: 'La 3s: asyncio.open_connection("1.1.1.1", 443), timeout 1.5s. Tranziția OFFLINE -> ONLINE setează net_online_event și trezește instant worker-ul outbox.',
  },
  {
    name: 'Worker alert_outbox (Telegram)',
    spec: 'httpx.AsyncClient (connect=2.0, read=3.0). Trimite sendMessage / sendPhoto cu fallback text-only la FileNotFoundError; marchează 4xx (exceptând 429) ca failed.',
  },
  {
    name: 'Snapshot Non-Blocant',
    spec: 'La declanșarea alertelor pornește task async POST http://127.0.0.1:8001/snapshot (timeout 2s) fără a întârzia HTTP 200 al /api/telemetry.',
  },
];

export function Phase2AWorkspace() {
  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="font-display text-base font-semibold text-slate-950">
            Matrice Middleware &amp; Control Acces (hub.py)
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

      <CodeViewer
        artifact={{
          id: 'hub-py',
          section: 'deploy',
          title: 'hub.py — EdgeGuard Core Backend (FastAPI + SQLite WAL)',
          filename: 'hub.py',
          targetPath: '/opt/edge_guard/hub.py',
          permissions: '0644',
          owner: 'pi:pi',
          language: 'bash',
          summary:
            'Rulează prin edge-core.service: /opt/edge_guard/venv/bin/python -m uvicorn hub:app --host 0.0.0.0 --port 8000',
          content: HUB_PY_RAW,
        }}
      />
    </div>
  );
}
