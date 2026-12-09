#!/usr/bin/env python3
"""EdgeGuard Phase 1 — Interactive Arduino Mega 2560 + ESP-12S Node Simulator.

Utilizează exclusiv biblioteca standard Python 3 (zero dependențe externe).
Citește EDGE_API_KEY din .env și trimite pachete conform contractului JSON:
  - POST /api/telemetry -> HTTP 200 {"ok": true, "alarm": bool, "relay": bool}
  - POST /api/vision    -> eveniment opțional de prezență/mișcare în ROI
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import random
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any


DEFAULT_BASE_URL = "http://127.0.0.1:8000"
DEFAULT_HEARTBEAT_SEC = 3.0

RFID_PRESETS = {
    "parent": ("04A1B2C3", "Părinte Principal"),
    "caregiver": ("04D4E5F6", "Îngrijitor Tura 1"),
    "senior": ("04789ABC", "Rezident Senior"),
    "unknown": ("DEADBEEF", "Card Necunoscut"),
}


def load_dotenv(explicit_path: str | None = None) -> dict[str, str]:
    """Încarcă perechi KEY=VALUE dintr-un fișier .env fără dependențe externe."""
    candidates: list[Path] = []
    if explicit_path:
        candidates.append(Path(explicit_path))
    else:
        candidates.extend(
            [
                Path.cwd() / ".env",
                Path(__file__).resolve().parent / ".env",
                Path("/opt/edge_guard/.env"),
            ]
        )

    loaded: dict[str, str] = {}
    for path in candidates:
        if not path.is_file():
            continue
        for raw_line in path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if key:
                loaded[key] = value
        loaded["__ENV_SOURCE__"] = str(path)
        break

    return loaded


def utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def build_telemetry_payload(
    *,
    gas_raw: int,
    mq_warming_up: bool = False,
    pir: bool = False,
    rfid_uid: str | None = None,
    temp_c: float | None = 23.4,
) -> dict[str, Any]:
    clamped_gas = max(0, min(1023, int(gas_raw)))
    return {
        "gas_raw": clamped_gas,
        "mq_warming_up": bool(mq_warming_up),
        "pir": bool(pir),
        "rfid_uid": rfid_uid,
        "temp_c": round(float(temp_c), 1) if temp_c is not None else None,
    }


def post_json(
    url: str,
    api_key: str,
    payload: dict[str, Any],
    timeout_sec: float = 4.0,
) -> tuple[int, dict[str, Any] | str]:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url=url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "X-API-Key": api_key,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                return resp.status, json.loads(raw)
            except json.JSONDecodeError:
                return resp.status, raw
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        try:
            return exc.code, json.loads(err_body)
        except json.JSONDecodeError:
            return exc.code, err_body
    except urllib.error.URLError as exc:
        return 0, f"Eroare conexiune: {exc.reason}"


class NodeSimulator:
    def __init__(self, base_url: str, api_key: str, heartbeat_sec: float) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.heartbeat_sec = heartbeat_sec
        self.node_dropped = False
        self.auto_heartbeat = False
        self._stop_event = threading.Event()
        self._print_lock = threading.Lock()
        self._hb_thread: threading.Thread | None = None

    def send_telemetry(self, label: str, payload: dict[str, Any]) -> None:
        url = f"{self.base_url}/api/telemetry"
        status, data = post_json(url, self.api_key, payload)
        ts = dt.datetime.now().strftime("%H:%M:%S")
        with self._print_lock:
            print(f"\n[{ts}] -> POST /api/telemetry ({label})")
            print(f"    REQ : {json.dumps(payload, ensure_ascii=False)}")
            if status == 200 and isinstance(data, dict):
                ok = data.get("ok")
                alarm = data.get("alarm")
                relay = data.get("relay")
                alarm_txt = "ON  (ALARMĂ ACTIVĂ)" if alarm else "OFF"
                relay_txt = "ON  (RELEU ACTIVAT)" if relay else "OFF"
                print(
                    f"    RESP: HTTP 200 | ok={ok} | alarm={alarm} [{alarm_txt}] | relay={relay} [{relay_txt}]"
                )
            elif status == 0:
                print(f"    ERR : {data}")
            else:
                print(f"    ERR : HTTP {status} | {data}")

    def send_vision_event(self, person_present: bool = True, motion_in_roi: bool = True) -> None:
        url = f"{self.base_url}/api/vision"
        payload = {
            "person_present": person_present,
            "motion_in_roi": motion_in_roi,
            "roi_id": "main_zone",
            "confidence": 0.89,
            "timestamp": utc_now_iso(),
        }
        status, data = post_json(url, self.api_key, payload)
        ts = dt.datetime.now().strftime("%H:%M:%S")
        with self._print_lock:
            print(f"\n[{ts}] -> POST /api/vision (ROI detecție)")
            print(f"    REQ : {json.dumps(payload, ensure_ascii=False)}")
            if status == 200 and isinstance(data, dict):
                print(
                    f"    RESP: HTTP 200 | ok={data.get('ok')} | alarm={data.get('alarm')} | relay={data.get('relay')}"
                )
            else:
                print(f"    ERR : HTTP {status} | {data}")

    def _heartbeat_loop(self) -> None:
        while not self._stop_event.wait(self.heartbeat_sec):
            if self.auto_heartbeat and not self.node_dropped:
                payload = build_telemetry_payload(
                    gas_raw=random.randint(110, 145),
                    mq_warming_up=False,
                    pir=False,
                    rfid_uid=None,
                    temp_c=round(23.0 + random.uniform(-0.4, 0.6), 1),
                )
                self.send_telemetry("Auto-Heartbeat", payload)

    def start_background_heartbeat(self) -> None:
        self._hb_thread = threading.Thread(target=self._heartbeat_loop, daemon=True)
        self._hb_thread.start()

    def stop(self) -> None:
        self._stop_event.set()


def print_menu(sim: NodeSimulator) -> None:
    hb_state = (
        "OPRIT (CĂDERE NOD SIMULATĂ — Watchdog activ)"
        if sim.node_dropped
        else ("PORNIT la %.1fs" % sim.heartbeat_sec if sim.auto_heartbeat else "MANUAL")
    )
    print("\n" + "=" * 68)
    print(f" EdgeGuard sim_node.py | Target: {sim.base_url} | Heartbeat: {hb_state}")
    print("=" * 68)
    print("  [1] Heartbeat normal       (gas_raw ~125, pir=false, rfid=null)")
    print("  [2] Spike gaz MQ-2         (gas_raw=680, mq_warming_up=false)")
    print("  [3] Trigger PIR            (pir=true, mișcare detectată)")
    print("  [4] Scan RFID Părinte      (rfid_uid=04A1B2C3)")
    print("  [5] Scan RFID Îngrijitor   (rfid_uid=04D4E5F6)")
    print("  [6] Scan RFID Necunoscut   (rfid_uid=DEADBEEF)")
    print("  [7] MQ-2 în warm-up        (gas_raw=720, mq_warming_up=true)")
    print("  [8] Toggle cădere nod      (oprește/repornește heartbeat ptr. Watchdog)")
    print("  [h] Toggle auto-heartbeat  (pornește/oprește trimiterea periodică)")
    print("  [v] Test POST /api/vision  (person_present=true, motion_in_roi=true)")
    print("  [q] Ieșire")
    print("-" * 68)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Simulator CLI interactiv pentru nodul Arduino Mega 2560 EdgeGuard."
    )
    parser.add_argument(
        "--url",
        default=None,
        help=f"URL de bază edge-core (implicit EDGE_CORE_URL sau {DEFAULT_BASE_URL})",
    )
    parser.add_argument(
        "--env",
        default=None,
        help="Cale explicită către fișierul .env (implicit ./.env sau /opt/edge_guard/.env)",
    )
    parser.add_argument(
        "--interval",
        type=float,
        default=DEFAULT_HEARTBEAT_SEC,
        help="Intervalul în secunde pentru auto-heartbeat (implicit 3.0s)",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    env_file = load_dotenv(args.env)

    api_key = os.environ.get("EDGE_API_KEY") or env_file.get("EDGE_API_KEY", "")
    if not api_key or api_key.startswith("replace_with_"):
        print(
            "ATENȚIE: EDGE_API_KEY lipsește sau are valoarea placeholder din .env.example.\n"
            "         Setează EDGE_API_KEY în .env (sau variabilă de mediu) înainte de teste cu autentificare.",
            file=sys.stderr,
        )

    env_port = os.environ.get("EDGE_PORT") or env_file.get("EDGE_PORT", "8000")
    base_url = (
        args.url
        or os.environ.get("EDGE_CORE_URL")
        or env_file.get("EDGE_CORE_URL")
        or f"http://127.0.0.1:{env_port}"
    )

    if "__ENV_SOURCE__" in env_file:
        print(f"Încărcat .env din: {env_file['__ENV_SOURCE__']}")

    sim = NodeSimulator(base_url=base_url, api_key=api_key, heartbeat_sec=args.interval)
    sim.start_background_heartbeat()
    print_menu(sim)

    try:
        while True:
            try:
                choice = input("\nComandă [1-8, h, v, m=meniu, q=ieșire] > ").strip().lower()
            except EOFError:
                break

            if choice == "q":
                break
            elif choice == "m":
                print_menu(sim)
            elif choice == "1":
                if sim.node_dropped:
                    print("Nodul este în stare de cădere simulată. Apasă [8] pentru revenire.")
                    continue
                sim.send_telemetry(
                    "Heartbeat normal",
                    build_telemetry_payload(
                        gas_raw=random.randint(115, 138),
                        mq_warming_up=False,
                        pir=False,
                        rfid_uid=None,
                        temp_c=23.4,
                    ),
                )
            elif choice == "2":
                if sim.node_dropped:
                    print("Nodul este în stare de cădere simulată. Apasă [8] pentru revenire.")
                    continue
                sim.send_telemetry(
                    "Spike gaz MQ-2",
                    build_telemetry_payload(
                        gas_raw=680,
                        mq_warming_up=False,
                        pir=False,
                        rfid_uid=None,
                        temp_c=24.1,
                    ),
                )
            elif choice == "3":
                if sim.node_dropped:
                    print("Nodul este în stare de cădere simulată. Apasă [8] pentru revenire.")
                    continue
                sim.send_telemetry(
                    "Trigger PIR",
                    build_telemetry_payload(
                        gas_raw=128,
                        mq_warming_up=False,
                        pir=True,
                        rfid_uid=None,
                        temp_c=23.5,
                    ),
                )
            elif choice == "4":
                uid, label = RFID_PRESETS["parent"]
                sim.send_telemetry(
                    f"Scan RFID {label}",
                    build_telemetry_payload(
                        gas_raw=122,
                        mq_warming_up=False,
                        pir=True,
                        rfid_uid=uid,
                        temp_c=23.4,
                    ),
                )
            elif choice == "5":
                uid, label = RFID_PRESETS["caregiver"]
                sim.send_telemetry(
                    f"Scan RFID {label}",
                    build_telemetry_payload(
                        gas_raw=124,
                        mq_warming_up=False,
                        pir=True,
                        rfid_uid=uid,
                        temp_c=23.4,
                    ),
                )
            elif choice == "6":
                uid, label = RFID_PRESETS["unknown"]
                sim.send_telemetry(
                    f"Scan RFID {label}",
                    build_telemetry_payload(
                        gas_raw=130,
                        mq_warming_up=False,
                        pir=True,
                        rfid_uid=uid,
                        temp_c=23.4,
                    ),
                )
            elif choice == "7":
                sim.send_telemetry(
                    "MQ-2 warm-up (spike ignorat de regulă)",
                    build_telemetry_payload(
                        gas_raw=720,
                        mq_warming_up=True,
                        pir=False,
                        rfid_uid=None,
                        temp_c=23.0,
                    ),
                )
            elif choice == "8":
                sim.node_dropped = not sim.node_dropped
                if sim.node_dropped:
                    print(
                        "SIMULARE CĂDERE NOD ACTIVĂ: telemetria este oprită.\n"
                        "Așteaptă 12s (Demo Mode) sau 60s (Producție) pentru declanșarea Watchdog-ului."
                    )
                else:
                    print("Nodul a revenit online. Se trimite heartbeat de reconectare...")
                    sim.send_telemetry(
                        "Reconectare nod",
                        build_telemetry_payload(gas_raw=120, temp_c=23.3),
                    )
            elif choice == "h":
                sim.auto_heartbeat = not sim.auto_heartbeat
                state = "PORNIT" if sim.auto_heartbeat else "OPRIT"
                print(f"Auto-heartbeat periodic ({sim.heartbeat_sec:.1f}s): {state}.")
            elif choice == "v":
                sim.send_vision_event(person_present=True, motion_in_roi=True)
            elif choice:
                print("Comandă necunoscută. Apasă [m] pentru meniu.")
    except KeyboardInterrupt:
        print("\nOprire simulator...")
    finally:
        sim.stop()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
