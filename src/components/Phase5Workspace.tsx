import serialBridgePyRaw from '../../serial_bridge.py?raw';
import verifyDemoShRaw from '../../verify_demo.sh?raw';
import { CodeViewer } from './CodeViewer';

export const SERIAL_BRIDGE_PY_RAW = serialBridgePyRaw;
export const VERIFY_DEMO_SH_RAW = verifyDemoShRaw;

const QA_CHECKS = [
  {
    check: 'vcgencmd get_throttled',
    expected: '0x0',
    purpose: 'Confirmă alimentare stabilă 5V/3A fără undervoltage sau thermal throttling.',
  },
  {
    check: 'Stocare SSD / SD fallback',
    expected: '/mnt/ssd sau /var/lib/edge_guard writable',
    purpose: 'Testează efectiv scrierea/ștergerea unui fișier probă înainte de pornirea demo-ului.',
  },
  {
    check: 'timedatectl NTP',
    expected: 'NTPSynchronized=yes',
    purpose: 'Garantează timestamp-uri corecte în SQLite, snapshot-uri și alerte Telegram.',
  },
  {
    check: 'GET 127.0.0.1:8000/health',
    expected: 'HTTP 200',
    purpose: 'Confirmă că backend-ul edge-core.service răspunde pe loopback.',
  },
  {
    check: 'POST <IP_ETH0>:8000/api/acknowledge',
    expected: 'HTTP 403',
    purpose: 'Demonstrează izolarea middleware-ului: rutele de control sunt blocate din rețea.',
  },
  {
    check: 'ip_forward & nftables wlan0',
    expected: 'ip_forward=0 + iifname "wlan0" drop',
    purpose: 'Verifică izolarea completă a AP-ului EdgeGuardAP față de uplink-ul eth0/usb0.',
  },
];

export function Phase5Workspace() {
  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <h2 className="font-display text-base font-semibold text-slate-950">
          Matrice Verificări Pre-Juriu (verify_demo.sh)
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-4 font-medium">Verificare</th>
                <th className="py-2 pr-4 font-medium">Așteptat</th>
                <th className="py-2 font-medium">Scop</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {QA_CHECKS.map((row) => (
                <tr key={row.check}>
                  <td className="py-2.5 pr-4 font-mono text-slate-900 whitespace-nowrap">
                    {row.check}
                  </td>
                  <td className="py-2.5 pr-4 font-mono text-[#16A34A] whitespace-nowrap">
                    {row.expected}
                  </td>
                  <td className="py-2.5 text-slate-600">{row.purpose}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <CodeViewer
        artifact={{
          id: 'serial-bridge-py',
          section: 'deploy',
          title: 'serial_bridge.py — Plan B USB Serial Bridge',
          filename: 'serial_bridge.py',
          targetPath: '/opt/edge_guard/serial_bridge.py',
          permissions: '0755',
          owner: 'pi:pi',
          language: 'env',
          summary:
            'Citește linii JSON de pe /dev/ttyACM0 (115200 baud, env EDGE_SERIAL_PORT/EDGE_SERIAL_BAUD/EDGE_TELEMETRY_URL) cu reconectare automată USB, trimite POST /api/telemetry cu X-API-Key și întoarce RELAY:1\\n sau RELAY:0\\n. Activabil ca serviciu la boot: sudo systemctl enable --now edge-serial-bridge.service.',
          content: SERIAL_BRIDGE_PY_RAW,
        }}
      />

      <CodeViewer
        artifact={{
          id: 'verify-demo-sh',
          section: 'deploy',
          title: 'verify_demo.sh — Audit Pre-Juriu Raspberry Pi 4',
          filename: 'verify_demo.sh',
          targetPath: '/opt/edge_guard/verify_demo.sh',
          permissions: '0755',
          owner: 'pi:pi',
          language: 'bash',
          summary:
            'Rulează cu sudo ./verify_demo.sh înainte de demonstrație pentru validare automată alimentare, stocare, NTP, /health 200, /api/acknowledge 403 pe eth0 (cu fallback automat usb0) și izolare nftables.',
          content: VERIFY_DEMO_SH_RAW,
        }}
      />
    </div>
  );
}
