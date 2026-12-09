import { AlertCircle, AlertTriangle } from 'lucide-react';
import type { Phase0Config, SectionId, ValidationIssue } from '../infraGenerator';

interface ConfigPanelProps {
  section: SectionId;
  config: Phase0Config;
  issues: ValidationIssue[];
  onChange: <K extends keyof Phase0Config>(key: K, value: Phase0Config[K]) => void;
}

export function ConfigPanel({ section, config, issues, onChange }: ConfigPanelProps) {
  const issueFor = (field: keyof Phase0Config) => issues.find((item) => item.field === field);

  const inputBase =
    'w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] transition-colors';

  const monoInput = `${inputBase} font-mono tabular-nums`;

  const renderFeedback = (field: keyof Phase0Config) => {
    const issue = issueFor(field);
    if (!issue) return null;
    const isError = issue.severity === 'error';
    return (
      <p
        role={isError ? 'alert' : 'status'}
        className={`mt-1.5 flex items-start gap-1.5 text-xs ${
          isError ? 'text-[#DC2626]' : 'text-[#D97706]'
        }`}
      >
        {isError ? (
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
        ) : (
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
        )}
        <span>{issue.message}</span>
      </p>
    );
  };

  return (
    <aside
      aria-label="Parametri configurabili"
      className="bg-white border border-slate-200 rounded-xl p-5 space-y-5"
    >
      <div className="space-y-1 pb-4 border-b border-slate-200">
        <h2 className="font-display text-base font-semibold text-slate-950">
          Parametri Faza 0
        </h2>
        <p className="text-xs text-slate-500 leading-relaxed">
          Modificările se propagă instant în toate artefactele dependente și în scriptul de instalare.
        </p>
      </div>

      {(section === 'network' || section === 'deploy') && (
        <div className="space-y-4">
          <h3 className="text-xs font-semibold text-slate-900">Wi-Fi Access Point & Izolare</h3>

          <div>
            <label htmlFor="ap-ssid" className="block text-xs font-medium text-slate-700 mb-1.5">
              SSID Access Point
            </label>
            <input
              id="ap-ssid"
              type="text"
              value={config.apSsid}
              onChange={(e) => onChange('apSsid', e.target.value)}
              className={monoInput}
            />
            {renderFeedback('apSsid')}
          </div>

          <div>
            <label htmlFor="ap-pass" className="block text-xs font-medium text-slate-700 mb-1.5">
              Validare parolă WPA2-PSK (nu se scrie în scripturi)
            </label>
            <input
              id="ap-pass"
              type="text"
              placeholder="Setată la rulare în .env (AP_PASS) sau mediu"
              value={config.apPassphrase}
              onChange={(e) => onChange('apPassphrase', e.target.value)}
              className={monoInput}
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Scripturile exportate citesc AP_PASS exclusiv din /opt/edge_guard/.env sau mediu (8–63 caractere).
            </p>
            {renderFeedback('apPassphrase')}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="ap-channel" className="block text-xs font-medium text-slate-700 mb-1.5">
                Canal 2.4 GHz (1–13)
              </label>
              <input
                id="ap-channel"
                type="number"
                min={1}
                max={13}
                value={config.apChannel}
                onChange={(e) => onChange('apChannel', Number(e.target.value))}
                className={monoInput}
              />
              {renderFeedback('apChannel')}
            </div>

            <div>
              <label htmlFor="ap-iface" className="block text-xs font-medium text-slate-700 mb-1.5">
                Interfață Wi-Fi
              </label>
              <input
                id="ap-iface"
                type="text"
                value={config.apInterface}
                onChange={(e) => onChange('apInterface', e.target.value)}
                className={monoInput}
              />
              {renderFeedback('apInterface')}
            </div>
          </div>

          <div>
            <label htmlFor="ap-cidr" className="block text-xs font-medium text-slate-700 mb-1.5">
              IP Static AP (CIDR)
            </label>
            <input
              id="ap-cidr"
              type="text"
              value={config.apIpCidr}
              onChange={(e) => onChange('apIpCidr', e.target.value)}
              className={monoInput}
            />
            {renderFeedback('apIpCidr')}
          </div>
        </div>
      )}

      {(section === 'systemd' || section === 'env' || section === 'deploy') && (
        <div className="space-y-4">
          {section === 'deploy' && <div className="h-px bg-slate-200" />}
          <h3 className="text-xs font-semibold text-slate-900">Runtime Python & Systemd</h3>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="linux-user" className="block text-xs font-medium text-slate-700 mb-1.5">
                Utilizator Linux
              </label>
              <input
                id="linux-user"
                type="text"
                value={config.linuxUser}
                onChange={(e) => onChange('linuxUser', e.target.value)}
                className={monoInput}
              />
              {renderFeedback('linuxUser')}
            </div>

            <div>
              <label htmlFor="core-port" className="block text-xs font-medium text-slate-700 mb-1.5">
                Port API Core
              </label>
              <input
                id="core-port"
                type="number"
                min={1024}
                max={65535}
                value={config.corePort}
                onChange={(e) => {
                  const port = Number(e.target.value);
                  onChange('corePort', port);
                  if (Number.isInteger(port) && port >= 1024 && port <= 65535) {
                    onChange('kioskUrl', `http://127.0.0.1:${port}`);
                    onChange('healthUrl', `http://127.0.0.1:${port}/health`);
                  }
                }}
                className={monoInput}
              />
              {renderFeedback('corePort')}
            </div>
          </div>

          <div>
            <label htmlFor="install-dir" className="block text-xs font-medium text-slate-700 mb-1.5">
              Director instalare
            </label>
            <input
              id="install-dir"
              type="text"
              value={config.installDir}
              onChange={(e) => onChange('installDir', e.target.value)}
              className={monoInput}
            />
            {renderFeedback('installDir')}
          </div>

          {section !== 'env' && (
            <>
              <div>
                <label htmlFor="uvicorn-target" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Modul Uvicorn (edge-core)
                </label>
                <input
                  id="uvicorn-target"
                  type="text"
                  value={config.uvicornTarget}
                  onChange={(e) => onChange('uvicornTarget', e.target.value)}
                  className={monoInput}
                />
                {renderFeedback('uvicornTarget')}
              </div>

              <div>
                <label htmlFor="vision-script" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Script Vision (edge-vision)
                </label>
                <input
                  id="vision-script"
                  type="text"
                  value={config.visionScript}
                  onChange={(e) => onChange('visionScript', e.target.value)}
                  className={monoInput}
                />
                {renderFeedback('visionScript')}
              </div>
            </>
          )}
        </div>
      )}

      {(section === 'kiosk' || section === 'env' || section === 'deploy') && (
        <div className="space-y-4">
          {(section === 'env' || section === 'deploy') && <div className="h-px bg-slate-200" />}
          <h3 className="text-xs font-semibold text-slate-900">Ecran 7&quot; Wayland & Audio wpctl</h3>

          {section !== 'env' && (
            <>
              <div>
                <label htmlFor="health-url" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Endpoint Health Check
                </label>
                <input
                  id="health-url"
                  type="text"
                  value={config.healthUrl}
                  onChange={(e) => onChange('healthUrl', e.target.value)}
                  className={monoInput}
                />
                {renderFeedback('healthUrl')}
              </div>

              <div>
                <label htmlFor="kiosk-url" className="block text-xs font-medium text-slate-700 mb-1.5">
                  URL interfață Kiosk
                </label>
                <input
                  id="kiosk-url"
                  type="text"
                  value={config.kioskUrl}
                  onChange={(e) => onChange('kioskUrl', e.target.value)}
                  className={monoInput}
                />
                {renderFeedback('kioskUrl')}
              </div>
            </>
          )}

          <div>
            <label htmlFor="audio-sink" className="block text-xs font-medium text-slate-700 mb-1.5">
              Filtru / ID sink wpctl (opțional)
            </label>
            <input
              id="audio-sink"
              type="text"
              placeholder="ex. HDMI, USB, bcm2835 sau 48"
              value={config.audioSinkMatch}
              onChange={(e) => onChange('audioSinkMatch', e.target.value)}
              className={monoInput}
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Lasă gol pentru @DEFAULT_AUDIO_SINK@ sau introdu un substring din `wpctl status`.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="audio-vol" className="block text-xs font-medium text-slate-700 mb-1.5">
                Volum wpctl (0.0–1.5)
              </label>
              <input
                id="audio-vol"
                type="text"
                value={config.audioVolume}
                onChange={(e) => onChange('audioVolume', e.target.value)}
                className={monoInput}
              />
              {renderFeedback('audioVolume')}
            </div>

            {section !== 'env' && (
              <div>
                <label htmlFor="health-timeout" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Timeout /health (s)
                </label>
                <input
                  id="health-timeout"
                  type="number"
                  min={5}
                  max={300}
                  value={config.healthTimeoutSec}
                  onChange={(e) => onChange('healthTimeoutSec', Number(e.target.value))}
                  className={monoInput}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
