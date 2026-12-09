"""SQLite WAL Store (Single Lock + BEGIN IMMEDIATE via asyncio.to_thread)."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Literal

from edgeguard.config import (
    BASE_DIR,
    FALLBACK_DB_PATH,
    SSD_DB_PATH,
    SSD_MOUNT_POINT,
    logger,
    utc_now_iso,
)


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
                        created_at TEXT NOT NULL,
                        next_attempt_at REAL
                    );
                    """
                )
                # Migrare idempotentă pentru bazele existente fără coloana next_attempt_at
                outbox_cols = {
                    str(r["name"])
                    for r in cur.execute("PRAGMA table_info(alert_outbox)").fetchall()
                }
                if "next_attempt_at" not in outbox_cols:
                    cur.execute("ALTER TABLE alert_outbox ADD COLUMN next_attempt_at REAL")
                cur.execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_outbox_status_id
                    ON alert_outbox(status, id);
                    """
                )
                cur.execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_outbox_status_next_attempt
                    ON alert_outbox(status, next_attempt_at, id);
                    """
                )
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS rfid_cards (
                        uid TEXT PRIMARY KEY,
                        label TEXT NOT NULL,
                        role TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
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
                    INSERT INTO alert_outbox (
                        message, snapshot_path, status, retry_count, last_error, created_at, next_attempt_at
                    )
                    VALUES (?, ?, 'pending', 0, NULL, ?, NULL)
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

    def _fetch_pending_outbox_sync(
        self, limit: int = 10, now_ts: float | None = None
    ) -> list[dict[str, Any]]:
        due_ts = time.time() if now_ts is None else now_ts
        with self._lock:
            conn = self._require_conn()
            rows = conn.execute(
                """
                SELECT id, message, snapshot_path, status, retry_count, last_error, created_at, next_attempt_at
                FROM alert_outbox
                WHERE status = 'pending'
                  AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
                ORDER BY id ASC
                LIMIT ?
                """,
                (due_ts, limit),
            ).fetchall()
            return [dict(r) for r in rows]

    async def fetch_pending_outbox(
        self, limit: int = 10, now_ts: float | None = None
    ) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._fetch_pending_outbox_sync, limit, now_ts)

    def _get_next_outbox_attempt_sync(self) -> float | None:
        with self._lock:
            conn = self._require_conn()
            row = conn.execute(
                """
                SELECT MIN(next_attempt_at) AS next_ts
                FROM alert_outbox
                WHERE status = 'pending'
                  AND next_attempt_at IS NOT NULL
                """
            ).fetchone()
            if row is None or row["next_ts"] is None:
                return None
            return float(row["next_ts"])

    async def get_next_outbox_attempt(self) -> float | None:
        return await asyncio.to_thread(self._get_next_outbox_attempt_sync)

    def _update_outbox_row_sync(
        self,
        row_id: int,
        status: Literal["pending", "sent", "failed"],
        retry_count: int,
        last_error: str | None,
        next_attempt_at: float | None = None,
    ) -> None:
        with self._lock:
            conn = self._require_conn()
            cur = conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                cur.execute(
                    """
                    UPDATE alert_outbox
                    SET status = ?, retry_count = ?, last_error = ?, next_attempt_at = ?
                    WHERE id = ?
                    """,
                    (status, retry_count, last_error, next_attempt_at, row_id),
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
        next_attempt_at: float | None = None,
    ) -> None:
        await asyncio.to_thread(
            self._update_outbox_row_sync,
            row_id,
            status,
            retry_count,
            last_error,
            next_attempt_at,
        )

    def _reset_pending_outbox_backoff_sync(self) -> int:
        with self._lock:
            conn = self._require_conn()
            cur = conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                cur.execute(
                    "UPDATE alert_outbox SET next_attempt_at = NULL WHERE status = 'pending'"
                )
                updated = cur.rowcount
                cur.execute("COMMIT")
                return updated
            except Exception:
                cur.execute("ROLLBACK")
                raise

    async def reset_pending_outbox_backoff(self) -> int:
        return await asyncio.to_thread(self._reset_pending_outbox_backoff_sync)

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

    def _list_rfid_cards_sync(self) -> list[dict[str, Any]]:
        with self._lock:
            conn = self._require_conn()
            rows = conn.execute(
                """
                SELECT uid, label, role, created_at
                FROM rfid_cards
                ORDER BY created_at DESC, uid ASC
                """
            ).fetchall()
            return [
                {
                    "uid": str(r["uid"]),
                    "label": str(r["label"]),
                    "role": str(r["role"]),
                    "created_at": str(r["created_at"]),
                }
                for r in rows
            ]

    async def list_rfid_cards(self) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._list_rfid_cards_sync)

    def _get_rfid_card_sync(self, uid: str) -> dict[str, Any] | None:
        norm_uid = uid.strip().upper()
        with self._lock:
            conn = self._require_conn()
            row = conn.execute(
                """
                SELECT uid, label, role, created_at
                FROM rfid_cards
                WHERE uid = ?
                """,
                (norm_uid,),
            ).fetchone()
            if row is None:
                return None
            return {
                "uid": str(row["uid"]),
                "label": str(row["label"]),
                "role": str(row["role"]),
                "created_at": str(row["created_at"]),
            }

    async def get_rfid_card(self, uid: str) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._get_rfid_card_sync, uid)

    def _upsert_rfid_card_sync(
        self, uid: str, label: str, role: str, created_at: str
    ) -> dict[str, Any]:
        norm_uid = uid.strip().upper()
        clean_label = label.strip()
        with self._lock:
            conn = self._require_conn()
            cur = conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                cur.execute(
                    """
                    INSERT INTO rfid_cards (uid, label, role, created_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(uid) DO UPDATE SET
                        label = excluded.label,
                        role = excluded.role,
                        created_at = excluded.created_at
                    """,
                    (norm_uid, clean_label, role, created_at),
                )
                cur.execute("COMMIT")
            except Exception:
                cur.execute("ROLLBACK")
                raise
            return {
                "uid": norm_uid,
                "label": clean_label,
                "role": role,
                "created_at": created_at,
            }

    async def upsert_rfid_card(self, uid: str, label: str, role: str) -> dict[str, Any]:
        return await asyncio.to_thread(
            self._upsert_rfid_card_sync, uid, label, role, utc_now_iso()
        )

    def _delete_rfid_card_sync(self, uid: str) -> bool:
        norm_uid = uid.strip().upper()
        with self._lock:
            conn = self._require_conn()
            cur = conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                cur.execute("DELETE FROM rfid_cards WHERE uid = ?", (norm_uid,))
                deleted = cur.rowcount > 0
                cur.execute("COMMIT")
                return deleted
            except Exception:
                cur.execute("ROLLBACK")
                raise

    async def delete_rfid_card(self, uid: str) -> bool:
        return await asyncio.to_thread(self._delete_rfid_card_sync, uid)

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
