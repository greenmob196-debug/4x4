import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Play, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  API_CONTRACT_OBJ,
  ARDUINO_PIN_DEFINES,
  evaluateSimulatedTelemetry,
  PHASE1_RAW_FILES,
  PINOUT_SPEC,
  PROFILES_DOC,
  type Phase1SectionId,
  type ProfileKey,
  type TelemetryRequest,
  type TelemetryResponse,
} from '../phase1Data';
import { CodeViewer } from './CodeViewer';

interface Phase1WorkspaceProps {
  section: Phase1SectionId;
}

interface SimLogEntry {
  id: number;
  time: string;
  label: string;
  request: TelemetryRequest;
  response: TelemetryResponse;
  triggeredRules: string[];
  rfidRole: string | null;
}

type ContractTab = 'telemetry' | 'vision' | 'ws';

export function Phase1Workspace({ section }: Phase1WorkspaceProps) {
  const [contractTab, setContractTab] = useState<ContractTab>('telemetry');
  const [selectedProfile, setSelectedProfile] = useState<ProfileKey>('senior');
  const [demoMode, setDemoMode] = useState<boolean>(false);

  // Interactive in-browser simulator state
  const [nodeDropped, setNodeDropped] = useState(false);
  const [lastAuthRfidMs, setLastAuthRfidMs] = useState<number | null>(null);
  const [simLogs, setSimLogs] = useState<SimLogEntry[]>([]);

  const runSimulationAction = (label: string, payload: TelemetryRequest) => {
    const nowMs = Date.now();
    const profileRules = PROFILES_DOC.profiles[selectedProfile].rules;
    const rfidEntry = payload.rfid_uid
      ? PROFILES_DOC.rfid_roles[payload.rfid_uid.toUpperCase()]
      : undefined;

    let effectiveLastAuth = lastAuthRfidMs;
    if (
      rfidEntry &&
      profileRules.pir_requires_rfid_window_sec.allowed_roles.includes(rfidEntry.role)
    ) {
      effectiveLastAuth = nowMs;
      setLastAuthRfidMs(nowMs);
    }

    const result = evaluateSimulatedTelemetry(
      selectedProfile,
      payload,
      effectiveLastAuth,
      nowMs
    );

    const time = new Date(nowMs).toLocaleTimeString('ro-RO', { hour12: false });
    setSimLogs((prev) => [
      {
        id: nowMs + Math.random(),
        time,
        label,
        request: payload,
        response: result.response,
        triggeredRules: result.triggeredRules,
        rfidRole: result.rfidRole,
      },
      ...prev.slice(0, 9),
    ]);
  };

  const activeContractArtifact = useMemo(() => {
    if (contractTab === 'telemetry') {
      return {
        id: 'contract-telemetry',
        section: 'deploy' as const,
        title: 'POST /api/telemetry — Request & HTTP 200 Response',
        filename: 'telemetry_contract.json',
        targetPath: '/contracts/api_contract.json (endpoints.post_telemetry)',
        permissions: '0644',
        owner: 'pi:pi',
        language: 'env' as const,
        summary:
          'Necesită header X-API-Key. Validează gas_raw (0–1023), mq_warming_up, pir, rfid_uid, temp_c și întoarce exact {"ok": true, "alarm": bool, "relay": bool}.',
        content: JSON.stringify(API_CONTRACT_OBJ.endpoints.post_telemetry, null, 2),
      };
    }
    if (contractTab === 'vision') {
      return {
        id: 'contract-vision',
        section: 'deploy' as const,
        title: 'POST /api/vision — Prezență & Mișcare în ROI',
        filename: 'vision_contract.json',
        targetPath: '/contracts/api_contract.json (endpoints.post_vision)',
        permissions: '0644',
        owner: 'pi:pi',
        language: 'env' as const,
        summary:
          'Evenimente trimise de edge-vision.service cu person_present, motion_in_roi, roi_id, confidence și timestamp ISO-8601 UTC.',
        content: JSON.stringify(API_CONTRACT_OBJ.endpoints.post_vision, null, 2),
      };
    }
    return {
      id: 'contract-ws',
      section: 'deploy' as const,
      title: 'WebSocket /ws — Snapshot complet către kiosk/index.html',
      filename: 'ws_contract.json',
      targetPath: '/contracts/api_contract.json (websocket)',
      permissions: '0644',
      owner: 'pi:pi',
      language: 'env' as const,
      summary:
        'Include senzori compleți, stare releu, alarme, ultimele 15 evenimente, coada outbox Telegram și telemetria de rețea/stocare/nod.',
      content: JSON.stringify(API_CONTRACT_OBJ.websocket, null, 2),
    };
  }, [contractTab]);

  if (section === 'p1-contracts') {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {(
              [
                { id: 'telemetry', label: 'POST /api/telemetry' },
                { id: 'vision', label: 'POST /api/vision' },
                { id: 'ws', label: 'WebSocket /ws' },
              ] as { id: ContractTab; label: string }[]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setContractTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-mono font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  contractTab === tab.id
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-950'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <span className="text-xs font-mono text-slate-500">
            Auth: Header X-API-Key · Content-Type: application/json
          </span>
        </div>

        <CodeViewer artifact={activeContractArtifact} />

        <CodeViewer
          artifact={{
            id: 'full-api-contract',
            section: 'deploy',
            title: 'Contract JSON Complet (api_contract.json)',
            filename: 'api_contract.json',
            targetPath: '/opt/edge_guard/contracts/api_contract.json',
            permissions: '0644',
            owner: 'pi:pi',
            language: 'env',
            summary: 'Schema JSON completă (Draft 2020-12) și exemple pentru toate cele 3 interfețe Faza 1.',
            content: PHASE1_RAW_FILES.apiContract,
          }}
        />
      </div>
    );
  }

  if (section === 'p1-pinout') {
    return (
      <div className="space-y-6">
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-950">
                {PINOUT_SPEC.board} + {PINOUT_SPEC.shield}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Alocare completă de pini verificată împotriva magistralei ESP-12S, header-ului dedicat RFID și I2C.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#16A34A]">
              <ShieldCheck className="w-4 h-4" />
              Zero conflicte cu shield-ul OSOYOO
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-3 px-4 font-medium">Periferic</th>
                  <th className="py-3 px-4 font-medium">Magistrală</th>
                  <th className="py-3 px-4 font-medium">Pini Mega 2560</th>
                  <th className="py-3 px-4 font-medium">Tensiune</th>
                  <th className="py-3 px-4 font-medium">Note de integrare</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {PINOUT_SPEC.allocations.map((row) => (
                  <tr key={row.peripheral} className="hover:bg-slate-50/60">
                    <td className="py-3 px-4 font-medium text-slate-950">{row.peripheral}</td>
                    <td className="py-3 px-4 font-mono text-slate-600">{row.bus}</td>
                    <td className="py-3 px-4 font-mono font-semibold text-[#1D4ED8] whitespace-nowrap">
                      {row.pins.join(', ')}
                    </td>
                    <td className="py-3 px-4 font-mono whitespace-nowrap">{row.voltage}</td>
                    <td className="py-3 px-4 text-slate-600 leading-relaxed">{row.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold text-slate-950">
            Pini Rezervați de Shield / Sistem (De Evitat)
          </h2>
          <div className="divide-y divide-slate-100">
            {PINOUT_SPEC.reserved_pins_do_not_use.map((item) => (
              <div
                key={item.pins}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4 text-xs"
              >
                <span className="font-mono font-semibold text-[#DC2626] sm:w-28 shrink-0">
                  {item.pins}
                </span>
                <span className="text-slate-600">{item.reason}</span>
              </div>
            ))}
          </div>
        </section>

        <CodeViewer
          artifact={{
            id: 'arduino-defines',
            section: 'deploy',
            title: 'Constante Firmware Arduino Mega 2560 (pins_edgeguard.h)',
            filename: 'pins_edgeguard.h',
            targetPath: '/firmware/edgeguard_mega/pins_edgeguard.h',
            permissions: '0644',
            owner: 'pi:pi',
            language: 'env',
            summary: 'Definiții directe #define pentru firmware-ul Arduino Mega 2560 + OSOYOO MEGA-IoT Shield.',
            content: ARDUINO_PIN_DEFINES,
          }}
        />
      </div>
    );
  }

  if (section === 'p1-profiles') {
    const profile = PROFILES_DOC.profiles[selectedProfile];
    const effectiveInactivity = demoMode
      ? PROFILES_DOC.demo_mode_multiplier.inactivity_seconds
      : profile.rules.inactivity_seconds.threshold_seconds;
    const effectiveWatchdog = demoMode
      ? PROFILES_DOC.demo_mode_multiplier.watchdog_seconds
      : PROFILES_DOC.demo_mode_multiplier.production_watchdog_seconds;

    return (
      <div className="space-y-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
              {(['senior', 'child', 'caregiver'] as ProfileKey[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSelectedProfile(key)}
                  className={`px-3.5 py-1.5 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selectedProfile === key
                      ? 'bg-white text-slate-950 shadow-xs'
                      : 'text-slate-600 hover:text-slate-950'
                  }`}
                >
                  {key}
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-800 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={demoMode}
                onChange={(e) => setDemoMode(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
              />
              <span>
                Demo Mode Multiplier{' '}
                <span className="font-mono text-slate-500">
                  (inactivitate {PROFILES_DOC.demo_mode_multiplier.inactivity_seconds}s · watchdog{' '}
                  {PROFILES_DOC.demo_mode_multiplier.watchdog_seconds}s)
                </span>
              </span>
            </label>
          </div>

          <div className="space-y-1">
            <h2 className="font-display text-lg font-semibold text-slate-950">
              {profile.display_name}
            </h2>
            <p className="text-xs text-slate-600">{profile.description}</p>
            <div className="pt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-slate-600">
              <span>Watchdog efectiv: {effectiveWatchdog}s</span>
              <span aria-hidden="true">·</span>
              <span>Inactivitate efectivă: {effectiveInactivity}s</span>
              <span aria-hidden="true">·</span>
              <span>Telegram: {PROFILES_DOC.notifications.telegram_enabled ? 'activ' : 'oprit'}</span>
              <span aria-hidden="true">·</span>
              <span>Media policy: {PROFILES_DOC.notifications.alert_media_policy}</span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2.5 pr-4 font-medium">Regulă Fixă</th>
                  <th className="py-2.5 pr-4 font-medium">Stare</th>
                  <th className="py-2.5 pr-4 font-medium">Prag / Parametri</th>
                  <th className="py-2.5 pr-4 font-medium">Releu</th>
                  <th className="py-2.5 font-medium text-right">Cooldown</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                <tr>
                  <td className="py-2.5 pr-4 font-mono font-medium text-slate-950">gas_threshold</td>
                  <td className="py-2.5 pr-4">
                    {profile.rules.gas_threshold.enabled ? 'Activă' : 'Dezactivată'}
                  </td>
                  <td className="py-2.5 pr-4 font-mono tabular-nums">
                    raw ≥ {profile.rules.gas_threshold.raw_threshold} (ignoră warm-up)
                  </td>
                  <td className="py-2.5 pr-4 font-medium text-[#DC2626]">
                    {profile.rules.gas_threshold.relay_on_trigger ? 'ON' : 'OFF'}
                  </td>
                  <td className="py-2.5 font-mono tabular-nums text-right">
                    {profile.rules.gas_threshold.cooldown_seconds}s
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-mono font-medium text-slate-950">
                    inactivity_seconds
                  </td>
                  <td className="py-2.5 pr-4">
                    {profile.rules.inactivity_seconds.enabled ? 'Activă' : 'Dezactivată'}
                  </td>
                  <td className="py-2.5 pr-4 font-mono tabular-nums">
                    {effectiveInactivity}s {demoMode ? '(demo override)' : '(producție)'}
                  </td>
                  <td className="py-2.5 pr-4">
                    {profile.rules.inactivity_seconds.relay_on_trigger ? 'ON' : 'OFF'}
                  </td>
                  <td className="py-2.5 font-mono tabular-nums text-right">
                    {profile.rules.inactivity_seconds.cooldown_seconds}s
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-mono font-medium text-slate-950">
                    pir_requires_rfid_window_sec
                  </td>
                  <td className="py-2.5 pr-4">
                    {profile.rules.pir_requires_rfid_window_sec.enabled ? 'Activă' : 'Dezactivată'}
                  </td>
                  <td className="py-2.5 pr-4 font-mono tabular-nums">
                    {profile.rules.pir_requires_rfid_window_sec.window_seconds}s · roluri:{' '}
                    {profile.rules.pir_requires_rfid_window_sec.allowed_roles.join(', ')}
                  </td>
                  <td className="py-2.5 pr-4">
                    {profile.rules.pir_requires_rfid_window_sec.relay_on_trigger ? 'ON' : 'OFF'}
                  </td>
                  <td className="py-2.5 font-mono tabular-nums text-right">
                    {profile.rules.pir_requires_rfid_window_sec.cooldown_seconds}s
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-mono font-medium text-slate-950">
                    vision_roi_alert
                  </td>
                  <td className="py-2.5 pr-4">
                    {profile.rules.vision_roi_alert.enabled ? 'Activă' : 'Dezactivată'}
                  </td>
                  <td className="py-2.5 pr-4 font-mono">
                    {profile.rules.vision_roi_alert.require_person_and_motion
                      ? 'person && motion'
                      : 'person || motion'}
                    {profile.rules.vision_roi_alert.suppress_when_authorized_rfid
                      ? ' · suprimat cu RFID'
                      : ''}
                  </td>
                  <td className="py-2.5 pr-4">
                    {profile.rules.vision_roi_alert.relay_on_trigger ? 'ON' : 'OFF'}
                  </td>
                  <td className="py-2.5 font-mono tabular-nums text-right">
                    {profile.rules.vision_roi_alert.cooldown_seconds}s
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="pt-3 border-t border-slate-200 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            {Object.entries(PROFILES_DOC.rfid_roles).map(([uid, info]) => (
              <div key={uid} className="space-y-0.5">
                <div className="font-mono font-semibold text-slate-900">{uid}</div>
                <div className="text-slate-600">
                  {info.label} · rol <span className="font-mono text-[#1D4ED8]">{info.role}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <CodeViewer
          artifact={{
            id: 'profiles-json',
            section: 'deploy',
            title: 'profiles.json',
            filename: 'profiles.json',
            targetPath: '/opt/edge_guard/profiles.json',
            permissions: '0644',
            owner: 'pi:pi',
            language: 'env',
            summary:
              'Configurația completă pentru scenariile senior, child și caregiver, maparea RFID, notificări metadata_only și demo_mode_multiplier.',
            content: PHASE1_RAW_FILES.profiles,
          }}
        />
      </div>
    );
  }

  // p1-simulator
  return (
    <div className="space-y-6">
      {/* Live Browser Telemetry Sandbox */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-950">
              Sandbox Evaluare Telemetrie ({selectedProfile})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Testează scenariile CLI din <code className="font-mono">sim_node.py</code> contra regulilor reale din{' '}
              <code className="font-mono">profiles.json</code>.
            </p>
          </div>

          <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
            {(['senior', 'child', 'caregiver'] as ProfileKey[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setSelectedProfile(key)}
                className={`px-3 py-1 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer ${
                  selectedProfile === key
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-950'
                }`}
              >
                {key}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={nodeDropped}
            onClick={() =>
              runSimulationAction('Heartbeat normal', {
                gas_raw: 126,
                mq_warming_up: false,
                pir: false,
                rfid_uid: null,
                temp_c: 23.4,
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5 text-[#1D4ED8]" />
            Heartbeat normal
          </button>

          <button
            type="button"
            disabled={nodeDropped}
            onClick={() =>
              runSimulationAction('Spike gaz MQ-2 (680)', {
                gas_raw: 680,
                mq_warming_up: false,
                pir: false,
                rfid_uid: null,
                temp_c: 24.1,
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#DC2626] bg-red-50/70 border border-red-200 hover:bg-red-50 disabled:opacity-40 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            Spike gaz MQ-2
          </button>

          <button
            type="button"
            disabled={nodeDropped}
            onClick={() =>
              runSimulationAction('Trigger PIR', {
                gas_raw: 128,
                mq_warming_up: false,
                pir: true,
                rfid_uid: null,
                temp_c: 23.5,
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            Trigger PIR
          </button>

          <button
            type="button"
            disabled={nodeDropped}
            onClick={() =>
              runSimulationAction('Scan RFID Părinte (04A1B2C3)', {
                gas_raw: 122,
                mq_warming_up: false,
                pir: true,
                rfid_uid: '04A1B2C3',
                temp_c: 23.4,
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            RFID Părinte
          </button>

          <button
            type="button"
            disabled={nodeDropped}
            onClick={() =>
              runSimulationAction('Scan RFID Îngrijitor (04D4E5F6)', {
                gas_raw: 124,
                mq_warming_up: false,
                pir: true,
                rfid_uid: '04D4E5F6',
                temp_c: 23.4,
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            RFID Îngrijitor
          </button>

          <button
            type="button"
            onClick={() => setNodeDropped((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border rounded-lg cursor-pointer whitespace-nowrap shrink-0 ${
              nodeDropped
                ? 'bg-amber-50 text-[#D97706] border-amber-300'
                : 'bg-white text-slate-800 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            {nodeDropped ? 'Revenire nod online' : 'Simulare cădere nod'}
          </button>
        </div>

        {nodeDropped && (
          <div
            role="status"
            className="flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950"
          >
            <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0" />
            <span>
              Nodul este în stare de cădere simulată (telemetrie oprită). În producție Watchdog-ul trece în stale la 12.5s și declanșează offline la 25s, iar în Demo Mode la 6s / 12s (conform profiles.json).
            </span>
          </div>
        )}

        {simLogs.length === 0 ? (
          <p className="text-xs text-slate-500 py-2">
            Apasă oricare dintre butoanele de mai sus pentru a inspecta payload-ul JSON și răspunsul HTTP 200 conform profilului activ.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 border-t border-slate-200">
            {simLogs.map((entry) => (
              <div key={entry.id} className="py-3 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-medium text-slate-900">
                    {entry.response.alarm ? (
                      <ShieldAlert className="w-4 h-4 text-[#DC2626] shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
                    )}
                    <span>{entry.label}</span>
                    <span className="font-mono text-slate-400 tabular-nums">{entry.time}</span>
                  </div>
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      entry.response.alarm ? 'text-[#DC2626]' : 'text-[#16A34A]'
                    }`}
                  >
                    HTTP 200 · alarm={String(entry.response.alarm)} · relay={String(entry.response.relay)}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-600 break-all">
                  REQ: {JSON.stringify(entry.request)}
                </div>
                {entry.triggeredRules.length > 0 && (
                  <div className="text-[11px] text-[#DC2626]">
                    Reguli declanșate: {entry.triggeredRules.join(' · ')}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <CodeViewer
        artifact={{
          id: 'sim-node-py',
          section: 'deploy',
          title: 'sim_node.py (CLI Interactiv Python 3 stdlib)',
          filename: 'sim_node.py',
          targetPath: '/opt/edge_guard/sim_node.py',
          permissions: '0755',
          owner: 'pi:pi',
          language: 'bash',
          summary:
            'Rulează din terminal fără dependențe pip suplimentare: python3 sim_node.py. Citește EDGE_API_KEY din .env și afișează alarm/relay din HTTP 200.',
          content: PHASE1_RAW_FILES.simNode,
        }}
      />
    </div>
  );
}
