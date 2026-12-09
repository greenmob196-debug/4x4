import { useMemo, useState } from 'react';
import kioskHtmlRaw from '../../kiosk/index.html?raw';
import { CodeViewer } from './CodeViewer';

export const KIOSK_INDEX_HTML_RAW = kioskHtmlRaw;

type PreviewPreset = 'normal' | 'gas_alarm' | 'offline_resilient' | 'warmup';

function buildPreviewSnapshot(preset: PreviewPreset): Record<string, unknown> {
  const nowIso = new Date().toISOString();
  const baseEvents = [
    {
      id: 204,
      timestamp: nowIso,
      rule: 'careledger_rfid',
      severity: 'info',
      message: 'CareLedger CHECK-IN: Îngrijitor Tura 1 (04D4E5F6)',
      acknowledged: true,
    },
    {
      id: 203,
      timestamp: nowIso,
      rule: 'profile_changed',
      severity: 'info',
      message: "Profil activ schimbat la 'senior'.",
      acknowledged: true,
    },
    {
      id: 202,
      timestamp: nowIso,
      rule: 'calibrate_mq',
      severity: 'info',
      message: 'Calibrare MQ-2 aplicată: gas_threshold = 380',
      acknowledged: true,
    },
  ];

  if (preset === 'gas_alarm') {
    return {
      type: 'state_snapshot',
      timestamp: nowIso,
      active_profile: 'senior',
      demo_mode: false,
      storage_mode: 'ssd',
      gas_threshold: 380,
      sensors: {
        gas_raw: 695,
        mq_warming_up: false,
        pir: true,
        rfid_uid: '04D4E5F6',
        rfid_role: 'caregiver',
        temp_c: 24.8,
        vision: {
          person_present: true,
          motion_in_roi: true,
          roi_id: 'main_zone',
          confidence: 0.92,
          timestamp: nowIso,
        },
      },
      relay: { active: true, source: 'auto', updated_at: nowIso },
      alarm: {
        active: true,
        level: 'critical',
        active_rules: ['gas_threshold'],
        acknowledged: false,
      },
      events: [
        {
          id: 205,
          timestamp: nowIso,
          rule: 'gas_threshold',
          severity: 'critical',
          message: 'Nivel gaz MQ-2 critic: 695 >= prag 380',
          acknowledged: false,
        },
        ...baseEvents,
      ],
      outbox: {
        pending_count: 1,
        failed_count: 0,
        last_sent_at: nowIso,
        last_error: null,
        telegram_enabled: true,
        alert_media_policy: 'metadata_only',
      },
      system: {
        network: {
          ap_ssid: 'EdgeGuardAP',
          ap_ip: '192.168.4.1',
          ap_clients: 1,
          uplink_online: true,
          wlan0_isolated: true,
        },
        storage: { storage_mode: 'ssd', db_size_mb: 3.1, disk_free_mb: 24500, disk_used_pct: 18.2 },
        node: { status: 'online', last_seen_at: nowIso, seconds_since_seen: 1.0, watchdog_timeout_sec: 25 },
      },
    };
  }

  if (preset === 'offline_resilient') {
    return {
      type: 'state_snapshot',
      timestamp: nowIso,
      active_profile: 'caregiver',
      demo_mode: true,
      storage_mode: 'sd_fallback',
      gas_threshold: 380,
      sensors: {
        gas_raw: 134,
        mq_warming_up: false,
        pir: false,
        rfid_uid: '04A1B2C3',
        rfid_role: 'parent',
        temp_c: 22.9,
        vision: {
          person_present: false,
          motion_in_roi: false,
          roi_id: 'main_zone',
          confidence: 0.12,
          timestamp: nowIso,
        },
      },
      relay: { active: false, source: 'auto', updated_at: nowIso },
      alarm: { active: false, level: 'ok', active_rules: [], acknowledged: true },
      events: [
        {
          id: 206,
          timestamp: nowIso,
          rule: 'node_watchdog',
          severity: 'warning',
          message: 'Uplink offline — 3 alerte păstrate în alert_outbox.',
          acknowledged: true,
        },
        ...baseEvents,
      ],
      outbox: {
        pending_count: 3,
        failed_count: 0,
        last_sent_at: null,
        last_error: 'Network error: ConnectTimeout',
        telegram_enabled: true,
        alert_media_policy: 'snapshot_on_critical',
      },
      system: {
        network: {
          ap_ssid: 'EdgeGuardAP',
          ap_ip: '192.168.4.1',
          ap_clients: 1,
          uplink_online: false,
          wlan0_isolated: true,
        },
        storage: {
          storage_mode: 'sd_fallback',
          db_size_mb: 1.8,
          disk_free_mb: 8400,
          disk_used_pct: 42.0,
        },
        node: { status: 'online', last_seen_at: nowIso, seconds_since_seen: 2.0, watchdog_timeout_sec: 12 },
      },
    };
  }

  if (preset === 'warmup') {
    return {
      type: 'state_snapshot',
      timestamp: nowIso,
      active_profile: 'child',
      demo_mode: false,
      storage_mode: 'ssd',
      gas_threshold: 360,
      sensors: {
        gas_raw: 510,
        mq_warming_up: true,
        pir: false,
        rfid_uid: null,
        rfid_role: null,
        temp_c: 23.1,
        vision: {
          person_present: true,
          motion_in_roi: false,
          roi_id: 'main_zone',
          confidence: 0.84,
          timestamp: nowIso,
        },
      },
      relay: { active: false, source: 'auto', updated_at: nowIso },
      alarm: { active: false, level: 'ok', active_rules: [], acknowledged: true },
      events: baseEvents,
      outbox: {
        pending_count: 0,
        failed_count: 0,
        last_sent_at: nowIso,
        last_error: null,
        telegram_enabled: true,
        alert_media_policy: 'metadata_only',
      },
      system: {
        network: {
          ap_ssid: 'EdgeGuardAP',
          ap_ip: '192.168.4.1',
          ap_clients: 1,
          uplink_online: true,
          wlan0_isolated: true,
        },
        storage: { storage_mode: 'ssd', db_size_mb: 2.4, disk_free_mb: 24500, disk_used_pct: 18.2 },
        node: { status: 'online', last_seen_at: nowIso, seconds_since_seen: 1.0, watchdog_timeout_sec: 25 },
      },
    };
  }

  return {
    type: 'state_snapshot',
    timestamp: nowIso,
    active_profile: 'senior',
    demo_mode: false,
    storage_mode: 'ssd',
    gas_threshold: 380,
    sensors: {
      gas_raw: 142,
      mq_warming_up: false,
      pir: false,
      rfid_uid: '04D4E5F6',
      rfid_role: 'caregiver',
      temp_c: 23.4,
      vision: {
        person_present: true,
        motion_in_roi: false,
        roi_id: 'main_zone',
        confidence: 0.91,
        timestamp: nowIso,
      },
    },
    relay: { active: false, source: 'auto', updated_at: nowIso },
    alarm: { active: false, level: 'ok', active_rules: [], acknowledged: true },
    events: baseEvents,
    outbox: {
      pending_count: 0,
      failed_count: 0,
      last_sent_at: nowIso,
      last_error: null,
      telegram_enabled: true,
      alert_media_policy: 'metadata_only',
    },
    system: {
      network: {
        ap_ssid: 'EdgeGuardAP',
        ap_ip: '192.168.4.1',
        ap_clients: 1,
        uplink_online: true,
        wlan0_isolated: true,
      },
      storage: { storage_mode: 'ssd', db_size_mb: 2.4, disk_free_mb: 24500, disk_used_pct: 18.2 },
      node: { status: 'online', last_seen_at: nowIso, seconds_since_seen: 1.0, watchdog_timeout_sec: 25 },
    },
  };
}

/**
 * Injects a preview-only local WebSocket + fetch shim strictly inside the iframe srcDoc
 * so the real kiosk/index.html file stays 100% pure production code.
 */
function buildPreviewSrcDoc(preset: PreviewPreset): string {
  const initialJson = JSON.stringify(buildPreviewSnapshot(preset)).replace(/<\//g, '<\\/');
  const shim = `<script>
(function() {
  var snap = ${initialJson};
  var activeSocket = null;
  function pushSnap() {
    if (activeSocket && typeof activeSocket.onmessage === 'function') {
      activeSocket.onmessage({ data: JSON.stringify(snap) });
    }
  }
  window.WebSocket = function() {
    var sock = { readyState: 1, close: function() {} };
    activeSocket = sock;
    setTimeout(function() {
      if (typeof sock.onopen === 'function') sock.onopen();
      pushSnap();
    }, 60);
    return sock;
  };
  window.fetch = function(path, opts) {
    var body = {};
    try { body = JSON.parse((opts && opts.body) || '{}'); } catch (e) {}
    var now = new Date().toISOString();
    var res = { ok: true };
    if (path === '/api/acknowledge') {
      snap.alarm.active = false;
      snap.alarm.level = 'ok';
      snap.alarm.active_rules = [];
      snap.relay.active = false;
      snap.relay.source = 'manual';
      snap.events.unshift({ id: Date.now(), timestamp: now, rule: 'acknowledge', severity: 'info', message: 'Alarmă și releu oprite prin ACKNOWLEDGE.', acknowledged: true });
    } else if (path === '/api/calibrate_mq') {
      if (snap.sensors.mq_warming_up && !body.force) {
        return Promise.resolve({ ok: false, status: 400, json: function() { return Promise.resolve({ detail: 'MQ-2 încă în warm-up' }); } });
      }
      snap.gas_threshold = Math.min(1023, snap.sensors.gas_raw + 150);
      res.gas_threshold = snap.gas_threshold;
      snap.events.unshift({ id: Date.now(), timestamp: now, rule: 'calibrate_mq', severity: 'info', message: 'Calibrare MQ-2: prag = ' + snap.gas_threshold, acknowledged: true });
    } else if (path === '/api/profile' && body.profile) {
      snap.active_profile = body.profile;
      snap.events.unshift({ id: Date.now(), timestamp: now, rule: 'profile_changed', severity: 'info', message: 'Profil activ: ' + body.profile, acknowledged: true });
    } else if (path === '/api/demo_mode') {
      snap.demo_mode = Boolean(body.demo_mode);
      snap.events.unshift({ id: Date.now(), timestamp: now, rule: 'demo_mode', severity: 'info', message: snap.demo_mode ? 'Demo Mode ACTIV (15s/12s)' : 'Demo Mode OPRIT', acknowledged: true });
    } else if (path === '/api/policy' && body.alert_media_policy) {
      snap.outbox.alert_media_policy = body.alert_media_policy;
      snap.events.unshift({ id: Date.now(), timestamp: now, rule: 'policy_changed', severity: 'info', message: 'Policy: ' + body.alert_media_policy, acknowledged: true });
    }
    pushSnap();
    return Promise.resolve({ ok: true, status: 200, json: function() { return Promise.resolve(res); } });
  };
})();
</script>`;
  return kioskHtmlRaw.replace('<script>', shim + '\n  <script>');
}

export function Phase2BWorkspace() {
  const [preset, setPreset] = useState<PreviewPreset>('normal');
  const srcDoc = useMemo(() => buildPreviewSrcDoc(preset), [preset]);

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-950">
              Preview Interactiv 1:1 — Ecran Touch 7&quot; (800 × 480 px)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Zero scroll vertical, zero CDN-uri, toate butoanele ≥ 48px. Comută scenariul sau apasă direct butoanele din kiosk.
            </p>
          </div>

          <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
            {(
              [
                { id: 'normal', label: 'Normal (ONLINE · SSD)' },
                { id: 'gas_alarm', label: 'Alertă Gaz + Sirenă' },
                { id: 'offline_resilient', label: 'Offline (3 în coadă)' },
                { id: 'warmup', label: 'MQ Warming Up' },
              ] as { id: PreviewPreset; label: string }[]
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setPreset(item.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  preset === item.id
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-950'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto pb-1">
          <div className="inline-block p-3 bg-slate-900 rounded-2xl border border-slate-700">
            <iframe
              key={preset}
              title="EdgeGuard Kiosk 800x480 Preview"
              srcDoc={srcDoc}
              width={800}
              height={480}
              className="block rounded-lg border border-slate-700 bg-[#0b1120]"
            />
          </div>
        </div>
      </section>

      <CodeViewer
        artifact={{
          id: 'kiosk-index-html',
          section: 'deploy',
          title: 'kiosk/index.html — EdgeGuard Touch Kiosk 7" (800×480, zero CDN)',
          filename: 'index.html',
          targetPath: '/opt/edge_guard/kiosk/index.html',
          permissions: '0644',
          owner: 'pi:pi',
          language: 'env',
          summary:
            'Fișier unic complet (HTML + CSS + JS inline), servit de hub.py pe GET / exclusiv pe 127.0.0.1 pentru Chromium --kiosk.',
          content: KIOSK_INDEX_HTML_RAW,
        }}
      />
    </div>
  );
}
