import nodeMegaInoRaw from '../../node_mega/node_mega.ino?raw';
import { CodeViewer } from './CodeViewer';

export const NODE_MEGA_INO_RAW = nodeMegaInoRaw;

const FIRMWARE_GUARANTEES = [
  {
    label: 'Zero Arduino String',
    detail: 'Exclusiv buffere statice char[] (jsonBuf, reqBuf, respBuf, pending_rfid_uid), snprintf, dtostrf și strstr — zero fragmentare de heap pe AVR Mega 2560.',
  },
  {
    label: 'WiFiEsp DHCP + Plan B Serial',
    detail: 'Serial1 (D18/D19, ESP_BAUD 115200/9600), DHCP pe EdgeGuardAP, POST /api/telemetry cu X-API-Key și Connection: close. Comutator #define USE_SERIAL_FALLBACK true dezactivează Wi-Fi și trimite JSON pe USB Serial (citind RELAY:1 / RELAY:0).',
  },
  {
    label: 'Evenimente + Latch până la 200',
    detail: 'Polling la 2s + trimitere imediată pe PIR ISR (D2 RISING), scan RFID sau spike MQ-2. pending_pir și pending_rfid_uid rămân blocate (latched) până la confirmare HTTP 200.',
  },
  {
    label: 'RC522 SPI 1 MHz + Re-Init 30s',
    detail: 'SPI hardware (50–52, SS D48, RST D49, D53 OUTPUT HIGH) la 1 MHz (SPISettings(1000000, MSBFIRST, SPI_MODE0)) cu mfrc522.PCD_Init() și verificare VersionReg la fiecare 30s.',
  },
  {
    label: 'MQ-2 Warm-Up 90s & DHT11 Safe',
    detail: 'mq_warming_up=true în primele 90000 ms (millis()); DHT11 pe D22 citit la 2.5s cu isnan() -> trimite null valid în JSON, niciodată NaN.',
  },
  {
    label: 'Releu 1 Canal (Fără Buzzer)',
    detail: 'Pin D6 inițializat OFF înainte de pinMode OUTPUT, inversabil prin #define RELAY_ACTIVE_LOW true, comandat din răspunsul HTTP 200 ("relay":true/false).',
  },
];

export function Phase4Workspace() {
  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <h2 className="font-display text-base font-semibold text-slate-950">
          Garanții Firmware Arduino Mega 2560 + OSOYOO MEGA-IoT Shield
        </h2>
        <div className="divide-y divide-slate-100">
          {FIRMWARE_GUARANTEES.map((item) => (
            <div key={item.label} className="py-2.5 flex flex-col sm:flex-row gap-1 sm:gap-5 text-xs">
              <span className="font-semibold text-slate-900 sm:w-52 shrink-0">{item.label}</span>
              <span className="text-slate-600 leading-relaxed">{item.detail}</span>
            </div>
          ))}
        </div>
      </section>

      <CodeViewer
        artifact={{
          id: 'node-mega-ino',
          section: 'deploy',
          title: 'node_mega/node_mega.ino — Firmware Arduino Mega 2560',
          filename: 'node_mega.ino',
          targetPath: '/node_mega/node_mega.ino',
          permissions: '0644',
          owner: 'pi:pi',
          language: 'env',
          summary:
            'Biblioteci Arduino necesare: WiFiEsp, MFRC522, DHT sensor library. Setează WIFI_PASS (identic cu AP_PASS) și EDGE_API_KEY din /opt/edge_guard/.env înainte de upload.',
          content: NODE_MEGA_INO_RAW,
        }}
      />
    </div>
  );
}
