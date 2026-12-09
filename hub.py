#!/usr/bin/env python3
"""EdgeGuard Phase 2A — Core Hub Backend (FastAPI + SQLite WAL + Rule Engine).

Respectă strict contractul JSON din Faza 1 și cerințele operaționale RPi 4:
- SQLite WAL (busy_timeout=5000, synchronous=NORMAL, threading.Lock + BEGIN IMMEDIATE
  via asyncio.to_thread) pe /mnt/ssd/events.db (3 retry-uri la 1s dacă /mnt/ssd e montat)
  cu fallback automat pe /var/lib/edge_guard/events.db și expunere storage_mode în UI.
- Middleware strict IP + X-API-Key.
- Rule Engine pe cele 4 reguli din profiles.json + CareLedger RFID + cooldown/hysteresis
  exclusiv cu time.monotonic().
- Watchdog nod hardware (25s normal / 12s Demo Mode) cu alerte edge-triggered.
- Active Net Probe la 3s (TCP 1.1.1.1:443, timeout 1.5s, fără DNS) -> net_online_event.
- Worker alert_outbox (httpx.AsyncClient, connect=2.0, read=3.0) pentru Telegram.
- Apel async non-blocant POST http://127.0.0.1:8001/snapshot (timeout 2s) la alerte.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import hmac
import ipaddress
import json
import logging
import os
import shutil
import sqlite3
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

import httpx
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field


# =============================================================================
# Logging & Configuration
# =============================================================================

logging.basicConfig(
    level=os.environ.get("EDGE_LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("edgeguard.hub")

BASE_DIR = Path(__file__).resolve().parent
PROFILES_PATH = Path(os.environ.get("EDGE_PROFILES_PATH", str(BASE_DIR / "profiles.json")))
INDEX_HTML_PATH = Path(os.environ.get("EDGE_INDEX_HTML", str(BASE_DIR / "index.html")))

SSD_MOUNT_POINT = Path(os.environ.get("EDGE_SSD_MOUNT", "/mnt/ssd"))
SSD_DB_PATH = SSD_MOUNT_POINT / "events.db"
FALLBACK_DB_PATH = Path(os.environ.get("EDGE_FALLBACK_DB", "/var/lib/edge_guard/events.db"))

SNAPSHOT_ENDPOINT = os.environ.get("EDGE_SNAPSHOT_URL", "http://127.0.0.1:8001/snapshot")
ALLOWED_SNAPSHOT_DIRS = (
    (SSD_MOUNT_POINT / "snapshots").resolve(),
    Path("/var/lib/edge_guard/snapshots").resolve(),
    Path("/opt/edge_guard/snapshots").resolve(),
    Path("/tmp/edge_guard_snapshots").resolve(),
)

AP_NETWORK = ipaddress.ip_network("192.168.4.0/24")
LOOPBACK_IPS = frozenset({"127.0.0.1", "::1"})

CONTROL_EXACT_PATHS = frozenset(
    {
        "/",
        "/ws",
        "/docs",
        "/redoc",
        "/openapi.json",
        "/api/acknowledge",
        "/api/profile",
        "/api/demo_mode",
        "/api/policy",
        "/api/calibrate_mq",
    }
)

WATCHDOG_NORMAL_SEC = 25.0
WATCHDOG_DEMO_SEC = 12.0
GAS_HYSTERESIS_DELTA = 40
RFID_DEBOUNCE_SEC = 3.0
NET_PROBE_HOST = "1.1.1.1"
NET_PROBE_PORT = 443
NET_PROBE_INTERVAL_SEC = 3.0
NET_PROBE_TIMEOUT_SEC = 1.5
OUTBOX_MAX_RETRIES = 5


def load_env_file() -> None:
    """Încarcă .env dacă variabilele nu sunt deja injectate de systemd EnvironmentFile."""
    for candidate in (Path("/opt/edge_guard/.env"), BASE_DIR / ".env"):
        if not candidate.is_file():
            continue
        for raw_line in candidate.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = val
        break


load_env_file()

EDGE_API_KEY = os.environ.get("EDGE_API_KEY", "").strip()
TELEGRAM_BOT_TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
TELEGRAM_CHAT_ID = os.environ.get("TELEGRAM_CHAT_ID", "").strip()


def utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _normalize_client_ip(host: str | None) -> str | None:
    if not host:
        return None
    try:
        addr = ipaddress.ip_address(host)
        if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
            return str(addr.ipv4_mapped)
        return str(addr)
    except ValueError:
        return None


def is_loopback_ip(host: str | None) -> bool:
    norm = _normalize_client_ip(host)
    return norm in LOOPBACK_IPS if norm else False


def is_telemetry_ip_allowed(host: str | None) -> bool:
    norm = _normalize_client_ip(host)
    if not norm:
        return False
    if norm == "127.0.0.1":
        return True
    try:
        addr = ipaddress.ip_address(norm)
    except ValueError:
        return False
    return isinstance(addr, ipaddress.IPv4Address) and addr in AP_NETWORK


def verify_api_key(provided: str | None) -> bool:
    if not EDGE_API_KEY or not provided:
        return False
    return hmac.compare_digest(provided.encode("utf-8"), EDGE_API_KEY.encode("utf-8"))


def is_safe_snapshot_path(raw_path: str | None) -> Path | None:
    """Validează că snapshot_path rămâne strict în directoarele permise."""
    if not raw_path or not isinstance(raw_path, str):
        return None
    try:
        resolved = Path(raw_path).resolve(strict=False)
    except (OSError, RuntimeError, ValueError):
        return None
    for allowed_dir in ALLOWED_SNAPSHOT_DIRS:
        try:
            if resolved.is_relative_to(allowed_dir):
                return resolved
        except ValueError:
            continue
    return None


# =============================================================================
# Pydantic Models (Strict Phase 1 Contract)
# =============================================================================


class TelemetryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    gas_raw: int = Field(..., ge=0, le=1023)
    mq_warming_up: bool
    pir: bool
    rfid_uid: str | None = Field(default=None, pattern=r"^[0-9A-Fa-f]{8,14}$")
    temp_c: float | None = Field(default=None, ge=-20.0, le=80.0)


class TelemetryOut(BaseModel):
    ok: Literal[True] = True
    alarm: bool
    relay: bool


class VisionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    person_present: bool
    motion_in_roi: bool
    roi_id: str = Field(..., min_length=1, max_length=64)
    confidence: float = Field(..., ge=0.0, le=1.0)
    timestamp: str = Field(..., min_length=10, max_length=64)


class VisionOut(BaseModel):
    ok: Literal[True] = True
    alarm: bool
    relay: bool
    received_at: str


class ProfileUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    profile: Literal["senior", "child", "caregiver"]


class DemoModeUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    demo_mode: bool


class PolicyUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    alert_media_policy: Literal["metadata_only", "snapshot_on_critical"] | None = None
    telegram_enabled: bool | None = None


class CalibrateMqIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    force: bool = False


# =============================================================================
# SQLite WAL Store (Single Lock + BEGIN IMMEDIATE via asyncio.to_thread)
# =============================================================================


class SQLiteStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.db_path: Path = FALLBACK_DB_PATH
        self.storage_mode: Literal["ssd", "sd_fallback"] = "sd_fallback"
        self._conn: sqlite3.Connection | None = None

    def _resolve_db_path_sync(self) -> tuple[Path, Literal["ssd", "sd_fallback"]]:
        # 3 retry-uri la 1s pentru /mnt/ssd la boot
        for attempt in range(1, 4):
            if os.path.ismount(str(SSD_MOUNT_POINT)):
                try:
                    SSD_MOUNT_POINT.mkdir(parents=True, exist_ok=True)
                    probe_file = SSD_MOUNT_POINT / ".edgeguard_write_probe"
                    probe_file.write_text("ok", encoding="utf-8")
                    probe_file.unlink(missing_ok=True)
                    logger.info("Stocare SSD detectată pe %s (încercarea %d/3).", SSD_DB_PATH, attempt)
                    return SSD_DB_PATH, "ssd"
                except OSError as exc:
                    logger.warning("SSD montat dar inscriptibil eșuat (%d/3): %s", attempt, exc)
            else:
                logger.info("/mnt/ssd nu este montat (încercarea %d/3)...", attempt)
            if attempt < 3:
                time.sleep(1.0)

        # Fallback automat pe /var/lib/edge_guard/events.db
        try:
            FALLBACK_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
            logger.warning("Fallback stocare activat pe %s.", FALLBACK_DB_PATH)
            return FALLBACK_DB_PATH, "sd_fallback"
        except OSError as exc:
            local_fallback = BASE_DIR / "events.db"
            logger.warning(
                "Nu s-a putut crea %s (%s); se folosește fallback local %s.",
                FALLBACK_DB_PATH,
                exc,
                local_fallback,
            )
            return local_fallback, "sd_fallback"

    def _init_sync(self) -> None:
        with self._lock:
            self.db_path, self.storage_mode = self._resolve_db_path_sync()
            self._conn = sqlite3.connect(
                str(self.db_path),
                timeout=5.0,
                isolation_level=None,  # Control explicit BEGIN IMMEDIATE
                check_same_thread=False,
            )
            self._conn.row_factory = sqlite3.Row
            cur = self._conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL;")
            cur.execute("PRAGMA busy_timeout=5000;")
            cur.execute("PRAGMA synchronous=NORMAL;")
            cur.execute("PRAGMA foreign_keys=ON;")

            cur.execute("BEGIN IMMEDIATE")
            try:
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS events (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        timestamp TEXT NOT NULL,
                        rule TEXT NOT NULL,
                        severity TEXT NOT NULL,
                        message TEXT NOT NULL,
                        acknowledged INTEGER NOT NULL DEFAULT 0,
                        details_json TEXT
                    );
                    """
                )
                cur.execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_events_id_desc
                    ON events(id DESC);
                    """
                )
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS alert_outbox (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        message TEXT NOT NULL,
                        snapshot_path TEXT,
                        status TEXT NOT NULL DEFAULT 'pending',
                        retry_count INTEGER NOT NULL DEFAULT 0,
                        last_error TEXT,
                        created_at TEXT NOT NULL
                    );
                    """
                )
                cur.execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_outbox_status_id
                    ON alert_outbox(status, id);
                    """
                )
                cur.execute("COMMIT")
            except Exception:
                cur.execute("ROLLBACK")
                raise

    async def initialize(self) -> None:
        await asyncio.to_thread(self._init_sync)

    def _close_sync(self) -> None:
        with self._lock:
            if self._conn is not None:
                self._conn.close()
                self._conn = None

    async def close(self) -> None:
        await asyncio.to_thread(self._close_sync)

    def _require_conn(self) -> sqlite3.Connection:
        if self._conn is None:
            raise RuntimeError("SQLiteStore nu este inițializat.")
        return self._conn

    def _insert_event_sync(
        self,
        timestamp: str,
        rule: str,
        severity: str,
        message: str,
        acknowledged: bool = False,
        details: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            conn = self._require_conn()
            cur = conn.cursor()
            details_json = json.dumps(details, ensure_ascii=False) if details else None
            cur.execute("BEGIN IMMEDIATE")
            try:
                cur.execute(
                    """
                    INSERT INTO events (timestamp, rule, severity, message, acknowledged, details_json)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (timestamp, rule, severity, message, 1 if acknowledged else 0, details_json),
                )
                event_id = int(cur.lastrowid or 0)
                cur.execute("COMMIT")
            except Exception:
                cur.execute("ROLLBACK")
                raise
            return {
                "id": event_id,
                "timestamp": timestamp,
                "rule": rule,
                "severity": severity,
                "message": message,
                "acknowledged": acknowledged,
            }

    async def insert_event(
        self,
        rule: str,
        severity: str,
        message: str,
        acknowledged: bool = False,
        details: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return await asyncio.to_thread(
            self._insert_event_sync,
            utc_now_iso(),
            rule,
            severity,
            message,
            acknowledged,
            details,
        )

    def _acknowledge_all_events_sync(self) -> int:
        with self._lock:
            conn = self._require_conn()
            cur = conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                cur.execute("UPDATE events SET acknowledged = 1 WHERE acknowledged = 0")
                updated = cur.rowcount
                cur.execute("COMMIT")
                return updated
            except Exception:
                cur.execute("ROLLBACK")
                raise

    async def acknowledge_all_events(self) -> int:
        return await asyncio.to_thread(self._acknowledge_all_events_sync)

    def _get_recent_events_sync(self, limit: int = 15) -> list[dict[str, Any]]:
        with self._lock:
            conn = self._require_conn()
            rows = conn.execute(
                """
                SELECT id, timestamp, rule, severity, message, acknowledged
                FROM events
                ORDER BY id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
            return [
                {
                    "id": int(r["id"]),
                    "timestamp": str(r["timestamp"]),
                    "rule": str(r["rule"]),
                    "severity": str(r["severity"]),
                    "message": str(r["message"]),
                    "acknowledged": bool(r["acknowledged"]),
                }
                for r in rows
            ]

    async def get_recent_events(self, limit: int = 15) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._get_recent_events_sync, limit)

    def _enqueue_outbox_sync(self, message: str, snapshot_path: str | None, created_at: str) -> int:
        with self._lock:
            conn = self._require_conn()
            cur = conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                cur.execute(
                    """
                    INSERT INTO alert_outbox (message, snapshot_path, status, retry_count, last_error, created_at)
                    VALUES (?, ?, 'pending', 0, NULL, ?)
                    """,
                    (message, snapshot_path, created_at),
                )
                row_id = int(cur.lastrowid or 0)
                cur.execute("COMMIT")
                return row_id
            except Exception:
                cur.execute("ROLLBACK")
                raise

    async def enqueue_outbox(self, message: str, snapshot_path: str | None) -> int:
        return await asyncio.to_thread(self._enqueue_outbox_sync, message, snapshot_path, utc_now_iso())

    def _fetch_pending_outbox_sync(self, limit: int = 10) -> list[dict[str, Any]]:
        with self._lock:
            conn = self._require_conn()
            rows = conn.execute(
                """
                SELECT id, message, snapshot_path, status, retry_count, last_error, created_at
                FROM alert_outbox
                WHERE status = 'pending'
                ORDER BY id ASC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    async def fetch_pending_outbox(self, limit: int = 10) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._fetch_pending_outbox_sync, limit)

    def _update_outbox_row_sync(
        self,
        row_id: int,
        status: Literal["pending", "sent", "failed"],
        retry_count: int,
        last_error: str | None,
    ) -> None:
        with self._lock:
            conn = self._require_conn()
            cur = conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                cur.execute(
                    """
                    UPDATE alert_outbox
                    SET status = ?, retry_count = ?, last_error = ?
                    WHERE id = ?
                    """,
                    (status, retry_count, last_error, row_id),
                )
                cur.execute("COMMIT")
            except Exception:
                cur.execute("ROLLBACK")
                raise

    async def update_outbox_row(
        self,
        row_id: int,
        status: Literal["pending", "sent", "failed"],
        retry_count: int,
        last_error: str | None,
    ) -> None:
        await asyncio.to_thread(self._update_outbox_row_sync, row_id, status, retry_count, last_error)

    def _get_outbox_stats_sync(self) -> dict[str, Any]:
        with self._lock:
            conn = self._require_conn()
            pending = conn.execute(
                "SELECT COUNT(*) AS cnt FROM alert_outbox WHERE status = 'pending'"
            ).fetchone()["cnt"]
            failed = conn.execute(
                "SELECT COUNT(*) AS cnt FROM alert_outbox WHERE status = 'failed'"
            ).fetchone()["cnt"]
            last_sent_row = conn.execute(
                "SELECT created_at FROM alert_outbox WHERE status = 'sent' ORDER BY id DESC LIMIT 1"
            ).fetchone()
            last_err_row = conn.execute(
                "SELECT last_error FROM alert_outbox WHERE last_error IS NOT NULL ORDER BY id DESC LIMIT 1"
            ).fetchone()
            return {
                "pending_count": int(pending),
                "failed_count": int(failed),
                "last_sent_at": str(last_sent_row["created_at"]) if last_sent_row else None,
                "last_error": str(last_err_row["last_error"]) if last_err_row else None,
            }

    async def get_outbox_stats(self) -> dict[str, Any]:
        return await asyncio.to_thread(self._get_outbox_stats_sync)

    def get_storage_metrics(self) -> dict[str, Any]:
        try:
            db_size_bytes = self.db_path.stat().st_size if self.db_path.exists() else 0
            usage = shutil.disk_usage(str(self.db_path.parent))
            disk_free_mb = int(usage.free / (1024 * 1024))
            disk_used_pct = round((usage.used / usage.total) * 100.0, 1) if usage.total else 0.0
        except OSError:
            db_size_bytes = 0
            disk_free_mb = 0
            disk_used_pct = 0.0

        return {
            "storage_mode": self.storage_mode,
            "db_path": str(self.db_path),
            "db_size_mb": round(db_size_bytes / (1024 * 1024), 2),
            "disk_free_mb": disk_free_mb,
            "disk_used_pct": disk_used_pct,
        }


# =============================================================================
# Hub State, Rule Engine & CareLedger
# =============================================================================


class EdgeGuardHub:
    def __init__(self, store: SQLiteStore) -> None:
        self.store = store
        self.profiles_doc: dict[str, Any] = self._load_profiles()
        self.active_profile: Literal["senior", "child", "caregiver"] = self.profiles_doc.get(
            "active_profile", "senior"
        )
        self.demo_mode: bool = bool(self.profiles_doc.get("demo_mode", False))

        notif = self.profiles_doc.get("notifications", {})
        self.telegram_enabled: bool = bool(notif.get("telegram_enabled", True))
        self.alert_media_policy: Literal["metadata_only", "snapshot_on_critical"] = notif.get(
            "alert_media_policy", "metadata_only"
        )

        # Dynamic MQ-2 threshold override per active session (set by /api/calibrate_mq)
        self.gas_threshold_override: int | None = None

        # Latest sensor snapshot
        self.sensors: dict[str, Any] = {
            "gas_raw": 0,
            "mq_warming_up": True,
            "pir": False,
            "rfid_uid": None,
            "rfid_role": None,
            "temp_c": None,
            "vision": {
                "person_present": False,
                "motion_in_roi": False,
                "roi_id": "main_zone",
                "confidence": 0.0,
                "timestamp": None,
            },
        }
        self.has_received_telemetry: bool = False

        # Relay & Alarm latched state
        self.alarm_active: bool = False
        self.alarm_level: Literal["ok", "warning", "critical"] = "ok"
        self.active_rules: set[str] = set()
        self.alarm_acknowledged: bool = True
        self.relay_active: bool = False
        self.relay_source: Literal["auto", "manual", "fail_safe"] = "auto"
        self.relay_updated_at: str = utc_now_iso()

        # Monotonic timers (exclusively time.monotonic())
        now_mono = time.monotonic()
        self.last_activity_mono: float = now_mono
        self.last_node_seen_mono: float | None = None
        self.last_node_seen_iso: str | None = None
        self.node_status: Literal["online", "stale", "offline"] = "offline"
        self.node_ever_seen: bool = False

        # Cooldowns & hysteresis (exclusively time.monotonic())
        self.rule_last_fired_mono: dict[str, float] = {}
        self.gas_in_alarm_hysteresis: bool = False

        # RFID CareLedger tracking (distinct from alarms)
        self.last_rfid_seen_mono: dict[str, float] = {}
        self.last_authorized_rfid_mono: float | None = None
        self.careledger_active_sessions: dict[str, dict[str, Any]] = {}

        # Network probe & outbox wake signals
        self.uplink_online: bool = False
        self.net_online_event = asyncio.Event()
        self.outbox_wakeup_event = asyncio.Event()

        # Active WebSocket clients (127.0.0.1 / ::1 only)
        self.ws_clients: set[WebSocket] = set()
        self._background_tasks: set[asyncio.Task[Any]] = set()

    def _load_profiles(self) -> dict[str, Any]:
        if not PROFILES_PATH.is_file():
            raise FileNotFoundError(f"Fișierul profiles.json lipsește la {PROFILES_PATH}")
        return json.loads(PROFILES_PATH.read_text(encoding="utf-8"))

    def current_profile_rules(self) -> dict[str, Any]:
        return self.profiles_doc["profiles"][self.active_profile]["rules"]

    def current_gas_threshold(self) -> int:
        if self.gas_threshold_override is not None:
            return self.gas_threshold_override
        return int(self.current_profile_rules()["gas_threshold"]["raw_threshold"])

    def current_watchdog_timeout(self) -> float:
        return WATCHDOG_DEMO_SEC if self.demo_mode else WATCHDOG_NORMAL_SEC

    def current_inactivity_threshold(self) -> float:
        if self.demo_mode:
            mult = self.profiles_doc.get("demo_mode_multiplier", {})
            return float(mult.get("inactivity_seconds", 15))
        return float(self.current_profile_rules()["inactivity_seconds"]["threshold_seconds"])

    def _effective_cooldown(self, rule_name: str, default_sec: float = 60.0) -> float:
        rules = self.current_profile_rules()
        base = float(rules.get(rule_name, {}).get("cooldown_seconds", default_sec))
        if self.demo_mode:
            scale = float(self.profiles_doc.get("demo_mode_multiplier", {}).get("cooldown_scale_factor", 0.25))
            return max(3.0, base * scale)
        return base

    def _can_fire_rule(self, rule_name: str, now_mono: float, cooldown_sec: float | None = None) -> bool:
        last_mono = self.rule_last_fired_mono.get(rule_name)
        if last_mono is None:
            return True
        effective_cd = cooldown_sec if cooldown_sec is not None else self._effective_cooldown(rule_name)
        return (now_mono - last_mono) >= effective_cd

    def _spawn_bg_task(self, coro: Any) -> None:
        task = asyncio.create_task(coro)
        self._background_tasks.add(task)
        task.add_done_callback(self._background_tasks.discard)

    async def _request_snapshot_nonblocking(self, rule: str, severity: str) -> str | None:
        """Apel async non-blocant POST http://127.0.0.1:8001/snapshot (timeout 2s)."""
        timeout = httpx.Timeout(2.0)
        payload = {
            "rule": rule,
            "severity": severity,
            "profile": self.active_profile,
            "timestamp": utc_now_iso(),
        }
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.post(SNAPSHOT_ENDPOINT, json=payload)
                if resp.status_code == 200:
                    data = resp.json()
                    raw_path = data.get("snapshot_path") or data.get("path")
                    safe_path = is_safe_snapshot_path(raw_path)
                    if safe_path is not None:
                        return str(safe_path)
                    if raw_path:
                        logger.warning("snapshot_path respins de validarea directorului: %s", raw_path)
                else:
                    logger.warning("Snapshot service a răspuns HTTP %d", resp.status_code)
        except Exception as exc:
            logger.warning("Apelul non-blocant /snapshot a eșuat: %s", exc)
        return None

    async def _dispatch_alert_side_effects(
        self,
        *,
        rule: str,
        severity: Literal["info", "warning", "critical"],
        message: str,
        request_snapshot: bool,
    ) -> None:
        """Rulează non-blocant: solicită /snapshot (timeout 2s), scrie în alert_outbox și trezește worker-ul."""
        snapshot_path: str | None = None
        if request_snapshot:
            captured_path = await self._request_snapshot_nonblocking(rule, severity)
            if self.alert_media_policy == "snapshot_on_critical" and severity == "critical":
                snapshot_path = captured_path

        outbox_msg = (
            f"[EdgeGuard · {self.active_profile.upper()} · {severity.upper()}] "
            f"{rule}: {message}"
        )
        await self.store.enqueue_outbox(outbox_msg, snapshot_path)
        self.outbox_wakeup_event.set()
        await self.broadcast_state()

    async def trigger_alert(
        self,
        *,
        rule: str,
        severity: Literal["warning", "critical"],
        message: str,
        latch_relay: bool,
        now_mono: float,
        request_snapshot: bool = True,
        details: dict[str, Any] | None = None,
    ) -> None:
        self.rule_last_fired_mono[rule] = now_mono
        self.alarm_active = True
        self.alarm_acknowledged = False
        self.active_rules.add(rule)

        if severity == "critical":
            self.alarm_level = "critical"
        elif self.alarm_level != "critical":
            self.alarm_level = "warning"

        # Logica releu: relay=true pe alertă critică / regulă cu relay_on_trigger până la ACKNOWLEDGE
        if latch_relay or severity == "critical":
            if not self.relay_active:
                self.relay_active = True
                self.relay_source = "auto"
                self.relay_updated_at = utc_now_iso()

        await self.store.insert_event(
            rule=rule,
            severity=severity,
            message=message,
            acknowledged=False,
            details=details,
        )

        # Non-blocking: nu blochează răspunsul HTTP 200 al /api/telemetry sau /api/vision
        self._spawn_bg_task(
            self._dispatch_alert_side_effects(
                rule=rule,
                severity=severity,
                message=message,
                request_snapshot=request_snapshot,
            )
        )

    async def _handle_rfid_careledger(self, uid_raw: str, now_mono: float) -> str:
        uid = uid_raw.upper()
        last_scan = self.last_rfid_seen_mono.get(uid)
        rfid_roles: dict[str, Any] = self.profiles_doc.get("rfid_roles", {})
        entry = rfid_roles.get(uid)
        role = entry["role"] if entry else "unknown"
        label = entry["label"] if entry else "Card Necunoscut"

        # Actualizează fereastra RFID autorizată pentru regulile PIR/Vision
        pir_allowed = self.current_profile_rules()["pir_requires_rfid_window_sec"].get(
            "allowed_roles", ["parent", "caregiver"]
        )
        if role in pir_allowed:
            self.last_authorized_rfid_mono = now_mono

        # Debounce 3s via time.monotonic() pentru a evita dublarea intrărilor CareLedger
        if last_scan is not None and (now_mono - last_scan) < RFID_DEBOUNCE_SEC:
            return role
        self.last_rfid_seen_mono[uid] = now_mono

        if entry:
            if uid in self.careledger_active_sessions:
                started = self.careledger_active_sessions.pop(uid)
                duration_s = int(max(0.0, now_mono - started["started_mono"]))
                msg = f"CareLedger CHECK-OUT: {label} ({role}, UID {uid}, durată {duration_s}s)"
                action = "check_out"
            else:
                self.careledger_active_sessions[uid] = {
                    "uid": uid,
                    "role": role,
                    "label": label,
                    "started_mono": now_mono,
                    "started_at": utc_now_iso(),
                }
                msg = f"CareLedger CHECK-IN: {label} ({role}, UID {uid})"
                action = "check_in"

            await self.store.insert_event(
                rule="careledger_rfid",
                severity="info",
                message=msg,
                acknowledged=True,
                details={"uid": uid, "role": role, "label": label, "action": action},
            )
        else:
            await self.store.insert_event(
                rule="rfid_unknown",
                severity="warning",
                message=f"Scan RFID neautorizat: UID {uid}",
                acknowledged=False,
                details={"uid": uid, "role": "unknown"},
            )

        return role

    async def process_telemetry(self, payload: TelemetryIn) -> TelemetryOut:
        now_mono = time.monotonic()
        now_iso = utc_now_iso()

        # Watchdog edge-triggered recovery: OFFLINE -> ONLINE
        was_offline = self.node_ever_seen and self.node_status == "offline"
        self.node_ever_seen = True
        self.has_received_telemetry = True
        self.last_node_seen_mono = now_mono
        self.last_node_seen_iso = now_iso
        self.node_status = "online"

        if was_offline:
            recovery_msg = "Nod hardware RECOVERED — telemetria Arduino Mega a fost reluată."
            await self.store.insert_event(
                rule="node_watchdog_recovered",
                severity="info",
                message=recovery_msg,
                acknowledged=True,
            )
            self._spawn_bg_task(
                self._dispatch_alert_side_effects(
                    rule="node_watchdog_recovered",
                    severity="info",
                    message=recovery_msg,
                    request_snapshot=False,
                )
            )

        # RFID CareLedger (distinct de sistemul de alarme)
        rfid_role: str | None = None
        if payload.rfid_uid:
            rfid_role = await self._handle_rfid_careledger(payload.rfid_uid, now_mono)
            self.last_activity_mono = now_mono

        # Actualizează snapshot senzori
        self.sensors["gas_raw"] = payload.gas_raw
        self.sensors["mq_warming_up"] = payload.mq_warming_up
        self.sensors["pir"] = payload.pir
        self.sensors["rfid_uid"] = payload.rfid_uid.upper() if payload.rfid_uid else None
        self.sensors["rfid_role"] = rfid_role
        self.sensors["temp_c"] = payload.temp_c

        rules = self.current_profile_rules()

        # Reset timer inactivitate la PIR
        if payload.pir and rules["inactivity_seconds"].get("reset_on_pir", True):
            self.last_activity_mono = now_mono

        # Regula 1: gas_threshold (cu hysteresis și cooldown time.monotonic())
        gas_rule = rules["gas_threshold"]
        if gas_rule.get("enabled", True):
            threshold = self.current_gas_threshold()
            ignore_warmup = gas_rule.get("ignore_during_warmup", True) and payload.mq_warming_up
            if not ignore_warmup:
                if payload.gas_raw >= threshold:
                    if not self.gas_in_alarm_hysteresis or self._can_fire_rule("gas_threshold", now_mono):
                        self.gas_in_alarm_hysteresis = True
                        await self.trigger_alert(
                            rule="gas_threshold",
                            severity="critical",
                            message=f"Nivel gaz MQ-2 critic: {payload.gas_raw} >= prag {threshold}",
                            latch_relay=bool(gas_rule.get("relay_on_trigger", True)),
                            now_mono=now_mono,
                            request_snapshot=True,
                            details={"gas_raw": payload.gas_raw, "threshold": threshold},
                        )
                elif payload.gas_raw <= max(0, threshold - GAS_HYSTERESIS_DELTA):
                    self.gas_in_alarm_hysteresis = False

        # Regula 3: pir_requires_rfid_window_sec
        pir_rule = rules["pir_requires_rfid_window_sec"]
        if pir_rule.get("enabled", False) and payload.pir:
            window_sec = float(pir_rule.get("window_seconds", 15))
            allowed_roles = pir_rule.get("allowed_roles", ["parent", "caregiver"])
            has_recent_rfid = (
                self.last_authorized_rfid_mono is not None
                and (now_mono - self.last_authorized_rfid_mono) <= window_sec
            )
            current_scan_ok = rfid_role in allowed_roles if rfid_role else False
            if not current_scan_ok and not has_recent_rfid:
                if self._can_fire_rule("pir_requires_rfid_window_sec", now_mono):
                    sev: Literal["warning", "critical"] = (
                        "critical" if pir_rule.get("severity") == "critical" else "warning"
                    )
                    await self.trigger_alert(
                        rule="pir_requires_rfid_window_sec",
                        severity=sev,
                        message=(
                            f"Mișcare PIR detectată fără autentificare RFID "
                            f"({', '.join(allowed_roles)}) în fereastra de {int(window_sec)}s"
                        ),
                        latch_relay=bool(pir_rule.get("relay_on_trigger", False)),
                        now_mono=now_mono,
                        request_snapshot=True,
                    )

        await self.broadcast_state()
        return TelemetryOut(ok=True, alarm=self.alarm_active, relay=self.relay_active)

    async def process_vision(self, payload: VisionIn) -> VisionOut:
        now_mono = time.monotonic()
        received_at = utc_now_iso()

        self.sensors["vision"] = {
            "person_present": payload.person_present,
            "motion_in_roi": payload.motion_in_roi,
            "roi_id": payload.roi_id,
            "confidence": payload.confidence,
            "timestamp": payload.timestamp,
        }

        rules = self.current_profile_rules()
        if (payload.person_present or payload.motion_in_roi) and rules["inactivity_seconds"].get(
            "reset_on_vision", True
        ):
            self.last_activity_mono = now_mono

        # Regula 4: vision_roi_alert
        vision_rule = rules["vision_roi_alert"]
        if vision_rule.get("enabled", False):
            require_both = bool(vision_rule.get("require_person_and_motion", True))
            triggered = (
                (payload.person_present and payload.motion_in_roi)
                if require_both
                else (payload.person_present or payload.motion_in_roi)
            )
            if triggered:
                suppress_rfid = bool(vision_rule.get("suppress_when_authorized_rfid", False))
                rfid_window = float(
                    rules["pir_requires_rfid_window_sec"].get("window_seconds", 20)
                )
                rfid_authorized = (
                    self.last_authorized_rfid_mono is not None
                    and (now_mono - self.last_authorized_rfid_mono) <= rfid_window
                )
                if not (suppress_rfid and rfid_authorized):
                    if self._can_fire_rule("vision_roi_alert", now_mono):
                        sev: Literal["warning", "critical"] = (
                            "critical" if vision_rule.get("severity") == "critical" else "warning"
                        )
                        await self.trigger_alert(
                            rule="vision_roi_alert",
                            severity=sev,
                            message=(
                                f"Detecție ROI '{payload.roi_id}' "
                                f"(persoană={payload.person_present}, mișcare={payload.motion_in_roi}, "
                                f"conf={payload.confidence:.2f})"
                            ),
                            latch_relay=bool(vision_rule.get("relay_on_trigger", False)),
                            now_mono=now_mono,
                            request_snapshot=True,
                            details=payload.model_dump(),
                        )

        await self.broadcast_state()
        return VisionOut(
            ok=True,
            alarm=self.alarm_active,
            relay=self.relay_active,
            received_at=received_at,
        )

    async def acknowledge(self) -> dict[str, Any]:
        self.alarm_active = False
        self.alarm_level = "ok"
        self.active_rules.clear()
        self.alarm_acknowledged = True
        self.gas_in_alarm_hysteresis = False

        if self.relay_active:
            self.relay_active = False
            self.relay_source = "manual"
            self.relay_updated_at = utc_now_iso()

        cooldowns_reset = False
        if self.demo_mode:
            self.rule_last_fired_mono.clear()
            self.last_activity_mono = time.monotonic()
            cooldowns_reset = True

        ack_count = await self.store.acknowledge_all_events()
        await self.store.insert_event(
            rule="acknowledge",
            severity="info",
            message=(
                "Alarmă și releu oprite prin ACKNOWLEDGE"
                + (" (cooldown-uri resetate în Demo Mode)." if cooldowns_reset else ".")
            ),
            acknowledged=True,
        )
        await self.broadcast_state()
        return {
            "ok": True,
            "alarm": self.alarm_active,
            "relay": self.relay_active,
            "acknowledged_events": ack_count,
            "cooldowns_reset": cooldowns_reset,
        }

    async def calibrate_mq(self, force: bool = False) -> dict[str, Any]:
        if not self.has_received_telemetry and not force:
            raise HTTPException(
                status_code=400,
                detail="Nu există încă telemetrie MQ-2 pentru calibrare.",
            )
        if self.sensors["mq_warming_up"] and not force:
            raise HTTPException(
                status_code=400,
                detail="Senzorul MQ-2 este încă în warm-up; așteaptă finalizarea sau folosește force=true.",
            )

        current_raw = int(self.sensors["gas_raw"])
        new_threshold = min(1023, current_raw + 150)
        self.gas_threshold_override = new_threshold

        await self.store.insert_event(
            rule="calibrate_mq",
            severity="info",
            message=f"Calibrare MQ-2 aplicată: gas_threshold = {current_raw} + 150 -> {new_threshold}",
            acknowledged=True,
            details={"current_gas_raw": current_raw, "new_gas_threshold": new_threshold},
        )
        await self.broadcast_state()
        return {
            "ok": True,
            "current_gas_raw": current_raw,
            "gas_threshold": new_threshold,
        }

    async def build_ws_snapshot(self, msg_type: Literal["state_snapshot", "state_update"] = "state_snapshot") -> dict[str, Any]:
        events = await self.store.get_recent_events(limit=15)
        outbox_stats = await self.store.get_outbox_stats()
        storage_metrics = self.store.get_storage_metrics()

        seconds_since_seen: float | None = None
        if self.last_node_seen_mono is not None:
            seconds_since_seen = round(max(0.0, time.monotonic() - self.last_node_seen_mono), 1)

        return {
            "type": msg_type,
            "timestamp": utc_now_iso(),
            "active_profile": self.active_profile,
            "demo_mode": self.demo_mode,
            "storage_mode": self.store.storage_mode,
            "gas_threshold": self.current_gas_threshold(),
            "sensors": self.sensors,
            "relay": {
                "active": self.relay_active,
                "source": self.relay_source,
                "updated_at": self.relay_updated_at,
            },
            "alarm": {
                "active": self.alarm_active,
                "level": self.alarm_level,
                "active_rules": sorted(self.active_rules),
                "acknowledged": self.alarm_acknowledged,
            },
            "careledger_active": list(self.careledger_active_sessions.values()),
            "events": events,
            "outbox": {
                **outbox_stats,
                "telegram_enabled": self.telegram_enabled,
                "alert_media_policy": self.alert_media_policy,
            },
            "system": {
                "network": {
                    "ap_ssid": os.environ.get("AP_SSID", "EdgeGuardAP"),
                    "ap_ip": "192.168.4.1",
                    "ap_clients": 1 if self.node_status == "online" else 0,
                    "uplink_online": self.uplink_online,
                    "wlan0_isolated": True,
                },
                "storage": storage_metrics,
                "node": {
                    "status": self.node_status,
                    "last_seen_at": self.last_node_seen_iso,
                    "seconds_since_seen": seconds_since_seen,
                    "watchdog_timeout_sec": int(self.current_watchdog_timeout()),
                },
            },
        }

    async def broadcast_state(self) -> None:
        if not self.ws_clients:
            return
        snapshot = await self.build_ws_snapshot(msg_type="state_update")
        dead: list[WebSocket] = []
        for ws in list(self.ws_clients):
            try:
                await ws.send_json(snapshot)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.ws_clients.discard(ws)

    # -------------------------------------------------------------------------
    # Background Loop 1: Hardware Watchdog + Inactivity Rule (time.monotonic())
    # -------------------------------------------------------------------------
    async def monitor_watchdog_and_inactivity_loop(self, stop_event: asyncio.Event) -> None:
        while not stop_event.is_set():
            now_mono = time.monotonic()

            # 1. Watchdog nod hardware (25s normal / 12s Demo Mode, edge-triggered)
            if self.node_ever_seen and self.last_node_seen_mono is not None:
                elapsed = now_mono - self.last_node_seen_mono
                timeout_sec = self.current_watchdog_timeout()
                if elapsed >= timeout_sec and self.node_status != "offline":
                    self.node_status = "offline"
                    await self.trigger_alert(
                        rule="node_watchdog",
                        severity="warning",
                        message=(
                            f"Nod hardware OFFLINE: lipsă telemetrie de {int(elapsed)}s "
                            f"(prag Watchdog {int(timeout_sec)}s)."
                        ),
                        latch_relay=False,
                        now_mono=now_mono,
                        request_snapshot=True,
                        details={"elapsed_sec": round(elapsed, 1), "timeout_sec": timeout_sec},
                    )
                    await self.broadcast_state()

            # 2. Regula 2: inactivity_seconds (15s Demo Mode / profil în producție)
            inactivity_rule = self.current_profile_rules()["inactivity_seconds"]
            if inactivity_rule.get("enabled", False):
                inactivity_elapsed = now_mono - self.last_activity_mono
                inactivity_limit = self.current_inactivity_threshold()
                if inactivity_elapsed >= inactivity_limit:
                    if self._can_fire_rule("inactivity_seconds", now_mono):
                        sev: Literal["warning", "critical"] = (
                            "critical" if inactivity_rule.get("severity") == "critical" else "warning"
                        )
                        await self.trigger_alert(
                            rule="inactivity_seconds",
                            severity=sev,
                            message=(
                                f"Inactivitate detectată de {int(inactivity_elapsed)}s "
                                f"(prag {int(inactivity_limit)}s)."
                            ),
                            latch_relay=bool(inactivity_rule.get("relay_on_trigger", False)),
                            now_mono=now_mono,
                            request_snapshot=True,
                            details={
                                "inactivity_sec": round(inactivity_elapsed, 1),
                                "threshold_sec": inactivity_limit,
                            },
                        )
                        await self.broadcast_state()

            try:
                await asyncio.wait_for(stop_event.wait(), timeout=1.0)
            except asyncio.TimeoutError:
                pass

    # -------------------------------------------------------------------------
    # Background Loop 2: Active Net Probe (1.1.1.1:443, timeout 1.5s, fără DNS)
    # -------------------------------------------------------------------------
    async def active_net_probe_loop(self, stop_event: asyncio.Event) -> None:
        while not stop_event.is_set():
            is_online = False
            writer: asyncio.StreamWriter | None = None
            try:
                _, writer = await asyncio.wait_for(
                    asyncio.open_connection(NET_PROBE_HOST, NET_PROBE_PORT),
                    timeout=NET_PROBE_TIMEOUT_SEC,
                )
                is_online = True
            except Exception:
                is_online = False
            finally:
                if writer is not None:
                    writer.close()
                    try:
                        await writer.wait_closed()
                    except Exception:
                        pass

            prev = self.uplink_online
            self.uplink_online = is_online

            if not prev and is_online:
                logger.info("Net Probe: OFFLINE -> ONLINE (trezire instantă worker alert_outbox).")
                self.net_online_event.set()
                await self.broadcast_state()
            elif prev and not is_online:
                logger.warning("Net Probe: ONLINE -> OFFLINE (alertele rămân în coada alert_outbox).")
                self.net_online_event.clear()
                await self.broadcast_state()

            try:
                await asyncio.wait_for(stop_event.wait(), timeout=NET_PROBE_INTERVAL_SEC)
            except asyncio.TimeoutError:
                pass

    # -------------------------------------------------------------------------
    # Background Loop 3: Telegram Alert Outbox Worker (httpx connect=2.0, read=3.0)
    # -------------------------------------------------------------------------
    async def _send_telegram_row(
        self, client: httpx.AsyncClient, row: dict[str, Any]
    ) -> tuple[Literal["sent", "pending", "failed"], str | None]:
        base_url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}"
        message = str(row["message"])
        snapshot_raw = row.get("snapshot_path")

        async def _post_text() -> httpx.Response:
            return await client.post(
                f"{base_url}/sendMessage",
                json={"chat_id": TELEGRAM_CHAT_ID, "text": message},
            )

        resp: httpx.Response | None = None
        safe_photo = is_safe_snapshot_path(snapshot_raw) if snapshot_raw else None

        if safe_photo is not None:
            try:
                photo_bytes = await asyncio.to_thread(safe_photo.read_bytes)
                resp = await client.post(
                    f"{base_url}/sendPhoto",
                    data={"chat_id": TELEGRAM_CHAT_ID, "caption": message[:1024]},
                    files={"photo": (safe_photo.name, photo_bytes, "image/jpeg")},
                )
            except FileNotFoundError:
                logger.warning(
                    "Snapshot lipsă (%s) pentru outbox #%s; fallback automat text-only.",
                    safe_photo,
                    row["id"],
                )
                resp = await _post_text()
            except OSError as exc:
                logger.warning(
                    "Eroare citire snapshot (%s) pentru outbox #%s; fallback text-only.",
                    exc,
                    row["id"],
                )
                resp = await _post_text()
        else:
            resp = await _post_text()

        if 200 <= resp.status_code < 300:
            return "sent", None

        sanitized_err = f"Telegram HTTP {resp.status_code}"
        if 400 <= resp.status_code < 500 and resp.status_code != 429:
            return "failed", sanitized_err
        return "pending", sanitized_err

    async def alert_outbox_worker_loop(self, stop_event: asyncio.Event) -> None:
        timeout = httpx.Timeout(connect=2.0, read=3.0, write=3.0, pool=2.0)
        async with httpx.AsyncClient(timeout=timeout) as client:
            while not stop_event.is_set():
                # Curăță semnalele înainte de citire pentru a evita race-conditions și busy-loop
                self.outbox_wakeup_event.clear()
                self.net_online_event.clear()

                if self.telegram_enabled and TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID and self.uplink_online:
                    pending_rows = await self.store.fetch_pending_outbox(limit=10)
                    for row in pending_rows:
                        if stop_event.is_set() or not self.uplink_online:
                            break
                        row_id = int(row["id"])
                        retries = int(row["retry_count"])
                        try:
                            new_status, err = await self._send_telegram_row(client, row)
                        except httpx.HTTPError as exc:
                            new_status = "pending"
                            err = f"Network error: {type(exc).__name__}"

                        if new_status == "sent":
                            await self.store.update_outbox_row(row_id, "sent", retries, None)
                        elif new_status == "failed":
                            await self.store.update_outbox_row(row_id, "failed", retries + 1, err)
                        else:
                            next_retries = retries + 1
                            final_status: Literal["pending", "failed"] = (
                                "failed" if next_retries >= OUTBOX_MAX_RETRIES else "pending"
                            )
                            await self.store.update_outbox_row(row_id, final_status, next_retries, err)

                    if pending_rows:
                        await self.broadcast_state()

                wait_tasks = [
                    asyncio.create_task(self.outbox_wakeup_event.wait()),
                    asyncio.create_task(self.net_online_event.wait()),
                    asyncio.create_task(stop_event.wait()),
                ]
                try:
                    _done, pending = await asyncio.wait(
                        wait_tasks,
                        timeout=10.0,
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    for t in pending:
                        t.cancel()
                except asyncio.CancelledError:
                    for t in wait_tasks:
                        t.cancel()
                    raise


# =============================================================================
# FastAPI Lifespan & Strict Access Control Middleware
# =============================================================================

store = SQLiteStore()
hub = EdgeGuardHub(store)
stop_bg_event = asyncio.Event()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await store.initialize()
    tasks = [
        asyncio.create_task(hub.monitor_watchdog_and_inactivity_loop(stop_bg_event)),
        asyncio.create_task(hub.active_net_probe_loop(stop_bg_event)),
        asyncio.create_task(hub.alert_outbox_worker_loop(stop_bg_event)),
    ]
    logger.info(
        "EdgeGuard Hub pornit (profile=%s, storage_mode=%s, db=%s).",
        hub.active_profile,
        store.storage_mode,
        store.db_path,
    )
    try:
        yield
    finally:
        stop_bg_event.set()
        hub.net_online_event.set()
        hub.outbox_wakeup_event.set()
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await store.close()


app = FastAPI(title="EdgeGuard Core Hub", version="2.0.0", lifespan=lifespan)


@app.middleware("http")
async def strict_ip_and_key_middleware(request: Request, call_next):
    path = request.url.path
    client_host = request.client.host if request.client else None

    # 1. Rutele de control și GET / acceptă exclusiv 127.0.0.1 / ::1
    if path in CONTROL_EXACT_PATHS:
        if not is_loopback_ip(client_host):
            return JSONResponse(
                status_code=403,
                content={"detail": "Acces interzis: ruta acceptă exclusiv localhost (127.0.0.1/::1)."},
            )
        return await call_next(request)

    # 2. /api/telemetry acceptă exclusiv 192.168.4.x sau 127.0.0.1 + X-API-Key
    if path == "/api/telemetry":
        if not is_telemetry_ip_allowed(client_host):
            return JSONResponse(
                status_code=403,
                content={"detail": "Acces interzis: /api/telemetry acceptă exclusiv 192.168.4.x sau 127.0.0.1."},
            )
        if not verify_api_key(request.headers.get("X-API-Key")):
            return JSONResponse(
                status_code=401,
                content={"detail": "Neautorizat: header X-API-Key lipsă sau invalid."},
            )
        return await call_next(request)

    # 3. /api/vision rulează local pe RPi (127.0.0.1 / ::1) + X-API-Key
    if path == "/api/vision":
        if not is_loopback_ip(client_host):
            return JSONResponse(
                status_code=403,
                content={"detail": "Acces interzis: /api/vision acceptă exclusiv localhost."},
            )
        if not verify_api_key(request.headers.get("X-API-Key")):
            return JSONResponse(
                status_code=401,
                content={"detail": "Neautorizat: header X-API-Key lipsă sau invalid."},
            )
        return await call_next(request)

    return await call_next(request)


# =============================================================================
# HTTP & WebSocket Routes
# =============================================================================


@app.get("/")
async def serve_kiosk_index():
    for candidate in (INDEX_HTML_PATH, BASE_DIR / "kiosk" / "index.html"):
        if candidate.is_file():
            return FileResponse(str(candidate), media_type="text/html")
    return HTMLResponse(
        content="<!doctype html><html><body><h1>EdgeGuard Core Hub</h1><p>Așteptare index.html Kiosk.</p></body></html>",
        status_code=200,
    )


@app.get("/health")
async def health_check() -> dict[str, Any]:
    return {
        "ok": True,
        "status": "healthy",
        "storage_mode": store.storage_mode,
        "active_profile": hub.active_profile,
        "demo_mode": hub.demo_mode,
        "node_status": hub.node_status,
        "uplink_online": hub.uplink_online,
        "timestamp": utc_now_iso(),
    }


@app.post("/api/telemetry", response_model=TelemetryOut)
async def post_telemetry(payload: TelemetryIn) -> TelemetryOut:
    return await hub.process_telemetry(payload)


@app.post("/api/vision", response_model=VisionOut)
async def post_vision(payload: VisionIn) -> VisionOut:
    return await hub.process_vision(payload)


@app.post("/api/acknowledge")
async def post_acknowledge() -> dict[str, Any]:
    return await hub.acknowledge()


@app.post("/api/profile")
async def post_profile(body: ProfileUpdateIn) -> dict[str, Any]:
    hub.active_profile = body.profile
    hub.gas_threshold_override = None
    hub.last_activity_mono = time.monotonic()
    await store.insert_event(
        rule="profile_changed",
        severity="info",
        message=f"Profil activ schimbat la '{body.profile}'.",
        acknowledged=True,
    )
    await hub.broadcast_state()
    return {
        "ok": True,
        "active_profile": hub.active_profile,
        "gas_threshold": hub.current_gas_threshold(),
    }


@app.post("/api/demo_mode")
async def post_demo_mode(body: DemoModeUpdateIn) -> dict[str, Any]:
    hub.demo_mode = body.demo_mode
    hub.last_activity_mono = time.monotonic()
    if body.demo_mode:
        hub.rule_last_fired_mono.clear()
    await store.insert_event(
        rule="demo_mode_changed",
        severity="info",
        message=(
            "Demo Mode ACTIVAT (inactivitate 15s, Watchdog 12s)."
            if body.demo_mode
            else "Demo Mode DEZACTIVAT (praguri producție, Watchdog 25s)."
        ),
        acknowledged=True,
    )
    await hub.broadcast_state()
    return {
        "ok": True,
        "demo_mode": hub.demo_mode,
        "watchdog_timeout_sec": int(hub.current_watchdog_timeout()),
        "inactivity_threshold_sec": int(hub.current_inactivity_threshold()),
    }


@app.post("/api/policy")
async def post_policy(body: PolicyUpdateIn) -> dict[str, Any]:
    if body.alert_media_policy is not None:
        hub.alert_media_policy = body.alert_media_policy
    if body.telegram_enabled is not None:
        hub.telegram_enabled = body.telegram_enabled
    await store.insert_event(
        rule="policy_changed",
        severity="info",
        message=(
            f"Politică notificări actualizată: telegram={hub.telegram_enabled}, "
            f"alert_media_policy={hub.alert_media_policy}."
        ),
        acknowledged=True,
    )
    await hub.broadcast_state()
    return {
        "ok": True,
        "telegram_enabled": hub.telegram_enabled,
        "alert_media_policy": hub.alert_media_policy,
    }


@app.post("/api/calibrate_mq")
async def post_calibrate_mq(body: CalibrateMqIn | None = None) -> dict[str, Any]:
    force = body.force if body is not None else False
    return await hub.calibrate_mq(force=force)


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    client_host = websocket.client.host if websocket.client else None
    if not is_loopback_ip(client_host):
        await websocket.close(code=1008, reason="Forbidden: localhost only")
        return

    await websocket.accept()
    hub.ws_clients.add(websocket)
    try:
        snapshot = await hub.build_ws_snapshot(msg_type="state_snapshot")
        await websocket.send_json(snapshot)
        while True:
            # Menține conexiunea deschisă; mesajele clientului pot cere re-snapshot
            msg = await websocket.receive_text()
            if msg.strip().lower() == "ping":
                await websocket.send_json({"type": "pong", "timestamp": utc_now_iso()})
    except WebSocketDisconnect:
        pass
    finally:
        hub.ws_clients.discard(websocket)


if __name__ == "__main__":
    import uvicorn

    host = os.environ.get("EDGE_HOST", "0.0.0.0")
    port = int(os.environ.get("EDGE_PORT", "8000"))
    uvicorn.run("hub:app", host=host, port=port, reload=False)
