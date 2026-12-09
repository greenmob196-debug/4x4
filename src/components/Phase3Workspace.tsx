import visionPyRaw from '../../vision.py?raw';
import { CodeViewer } from './CodeViewer';

export const VISION_PY_RAW = visionPyRaw;

const VISION_SPECS = [
  {
    label: 'Captură CSI (picamera2)',
    detail: '640×360 RGB888 (compatibil BGR OpenCV), 3–5 FPS hardware (implicit 4.0 FPS). Zero video salvat pe disc.',
  },
  {
    label: 'Detecție ROI în RAM',
    detail: 'Decupare ROI [80, 45, 480×270], GaussianBlur + absdiff față de fundal adaptiv, prag arie minimă 1200 px² și debounce 2/3 frame-uri.',
  },
  {
    label: 'Buffer Frame Protejat',
    detail: 'Doar ultimul frame este păstrat în RAM sub threading.Lock; /snapshot face o copie rapidă și eliberează lock-ul înainte de I/O.',
  },
  {
    label: 'Raportare Non-Blocantă Hub',
    detail: 'Thread dedicat POST http://127.0.0.1:8000/api/vision cu X-API-Key, timeout 1.5s, doar la schimbare de stare + keepalive la 10s.',
  },
  {
    label: 'Micro-Server Snapshot (8001)',
    detail: 'Legat strict pe 127.0.0.1:8001 (POST /snapshot): os.makedirs(exist_ok=True), salvare JPG pe /mnt/ssd/snapshots/ cu fallback /var/lib/edge_guard/snapshots/, verificare booleană cv2.imwrite(), rotație strictă 200 fișiere -> {"ok": true, "path": "..."}.',
  },
];

export function Phase3Workspace() {
  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <h2 className="font-display text-base font-semibold text-slate-950">
          Specificație Pipeline Vision &amp; Snapshot (Proces Separat)
        </h2>
        <div className="divide-y divide-slate-100">
          {VISION_SPECS.map((item) => (
            <div key={item.label} className="py-2.5 flex flex-col sm:flex-row gap-1 sm:gap-5 text-xs">
              <span className="font-semibold text-slate-900 sm:w-52 shrink-0">{item.label}</span>
              <span className="text-slate-600 leading-relaxed">{item.detail}</span>
            </div>
          ))}
        </div>
      </section>

      <CodeViewer
        artifact={{
          id: 'vision-py',
          section: 'deploy',
          title: 'vision.py — EdgeGuard Vision & Snapshot Micro-Service',
          filename: 'vision.py',
          targetPath: '/opt/edge_guard/vision.py',
          permissions: '0644',
          owner: 'pi:pi',
          language: 'bash',
          summary:
            'Rulează separat prin edge-vision.service: /opt/edge_guard/venv/bin/python /opt/edge_guard/vision.py',
          content: VISION_PY_RAW,
        }}
      />
    </div>
  );
}
