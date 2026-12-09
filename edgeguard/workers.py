"""Worker-e asincrone de fundal: Hardware Watchdog + Inactivitate, Active Net Probe și Telegram Outbox."""

from __future__ import annotations

import asyncio
import time
from typing import TYPE_CHECKING, Any, Literal

import httpx

from edgeguard.config import (
    NET_PROBE_HOST,
    NET_PROBE_INTERVAL_SEC,
    NET_PROBE_PORT,
    NET_PROBE_TIMEOUT_SEC,
    TELEGRAM_BOT_TOKEN,
    TELEGRAM_CHAT_ID,
    is_safe_snapshot_path,
    logger,
)

if TYPE_CHECKING:
    from edgeguard.rules import EdgeGuardHub


# =============================================================================
# Background Loop 1: Hardware Watchdog + Inactivity Rule (time.monotonic())
# =============================================================================


async def monitor_watchdog_and_inactivity_loop(
    hub: EdgeGuardHub, stop_event: asyncio.Event
) -> None:
    while not stop_event.is_set():
        now_mono = time.monotonic()

        # 1. Watchdog nod hardware (stale la 50% din timeout fără alertă, offline la 100% edge-triggered)
        if hub.node_ever_seen and hub.last_node_seen_mono is not None:
            elapsed = now_mono - hub.last_node_seen_mono
            timeout_sec = hub.current_watchdog_timeout()
            stale_sec = timeout_sec / 2.0
            if elapsed >= timeout_sec and hub.node_status != "offline":
                hub.node_status = "offline"
                await hub.trigger_alert(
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
                await hub.broadcast_state()
            elif stale_sec <= elapsed < timeout_sec and hub.node_status == "online":
                hub.node_status = "stale"
                logger.info(
                    "Nod hardware STALE: lipsă telemetrie de %.1fs (prag Watchdog %.0fs).",
                    elapsed,
                    timeout_sec,
                )
                await hub.broadcast_state()

        # 2. Regula 2: inactivity_seconds (15s Demo Mode / profil în producție)
        inactivity_rule = hub.current_profile_rules()["inactivity_seconds"]
        if inactivity_rule.get("enabled", False):
            inactivity_elapsed = now_mono - hub.last_activity_mono
            inactivity_limit = hub.current_inactivity_threshold()
            if inactivity_elapsed >= inactivity_limit:
                if hub._can_fire_rule("inactivity_seconds", now_mono):
                    sev: Literal["warning", "critical"] = (
                        "critical" if inactivity_rule.get("severity") == "critical" else "warning"
                    )
                    await hub.trigger_alert(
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
                    await hub.broadcast_state()

        try:
            await asyncio.wait_for(stop_event.wait(), timeout=1.0)
        except asyncio.TimeoutError:
            pass


# =============================================================================
# Background Loop 2: Active Net Probe (1.1.1.1:443, timeout 1.5s, fără DNS)
# =============================================================================


async def active_net_probe_loop(hub: EdgeGuardHub, stop_event: asyncio.Event) -> None:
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

        prev = hub.uplink_online
        hub.uplink_online = is_online

        if not prev and is_online:
            logger.info("Net Probe: OFFLINE -> ONLINE (trezire instantă worker alert_outbox).")
            await hub.store.reset_pending_outbox_backoff()
            hub.net_online_event.set()
            await hub.broadcast_state()
        elif prev and not is_online:
            logger.warning("Net Probe: ONLINE -> OFFLINE (alertele rămân în coada alert_outbox).")
            hub.net_online_event.clear()
            await hub.broadcast_state()

        try:
            await asyncio.wait_for(stop_event.wait(), timeout=NET_PROBE_INTERVAL_SEC)
        except asyncio.TimeoutError:
            pass


# =============================================================================
# Background Loop 3: Telegram Alert Outbox Worker (httpx connect=2.0, read=3.0)
# =============================================================================


async def send_telegram_row(
    client: httpx.AsyncClient, row: dict[str, Any]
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


async def compute_outbox_wait_timeout(hub: EdgeGuardHub) -> float:
    """Calculează timeout-ul până la cea mai apropiată scadență pending din outbox."""
    now_mono = time.monotonic()
    # Curăță intrările expirate din harta monotonică
    expired_ids = [rid for rid, due in hub._outbox_retry_due_mono.items() if due <= now_mono]
    for rid in expired_ids:
        hub._outbox_retry_due_mono.pop(rid, None)

    candidates: list[float] = [10.0]
    if hub._outbox_retry_due_mono:
        nearest_mono = min(hub._outbox_retry_due_mono.values())
        candidates.append(max(0.2, nearest_mono - now_mono))

    next_db_ts = await hub.store.get_next_outbox_attempt()
    if next_db_ts is not None:
        candidates.append(max(0.2, next_db_ts - time.time()))

    return min(candidates)


async def alert_outbox_worker_loop(hub: EdgeGuardHub, stop_event: asyncio.Event) -> None:
    timeout = httpx.Timeout(connect=2.0, read=3.0, write=3.0, pool=2.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        while not stop_event.is_set():
            # Curăță semnalele înainte de citire pentru a evita race-conditions și busy-loop
            hub.outbox_wakeup_event.clear()
            hub.net_online_event.clear()

            if hub.telegram_enabled and TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID and hub.uplink_online:
                pending_rows = await hub.store.fetch_pending_outbox(limit=10)
                max_retries = hub.outbox_max_retries()
                for row in pending_rows:
                    if stop_event.is_set() or not hub.uplink_online:
                        break
                    row_id = int(row["id"])
                    retries = int(row["retry_count"])
                    try:
                        new_status, err = await hub._send_telegram_row(client, row)
                    except httpx.HTTPError as exc:
                        new_status = "pending"
                        err = f"Network error: {type(exc).__name__}"

                    if new_status == "sent":
                        hub._outbox_retry_due_mono.pop(row_id, None)
                        await hub.store.update_outbox_row(row_id, "sent", retries, None, None)
                    elif new_status == "failed":
                        hub._outbox_retry_due_mono.pop(row_id, None)
                        await hub.store.update_outbox_row(row_id, "failed", retries + 1, err, None)
                    else:
                        next_retries = retries + 1
                        if next_retries >= max_retries:
                            hub._outbox_retry_due_mono.pop(row_id, None)
                            await hub.store.update_outbox_row(
                                row_id, "failed", next_retries, err, None
                            )
                        else:
                            backoff_sec = hub.compute_outbox_backoff_sec(next_retries)
                            next_attempt_ts = time.time() + backoff_sec
                            hub._outbox_retry_due_mono[row_id] = time.monotonic() + backoff_sec
                            logger.info(
                                "Outbox #%d reprogramat după %.0fs (încercarea %d/%d, eroare: %s).",
                                row_id,
                                backoff_sec,
                                next_retries,
                                max_retries,
                                err,
                            )
                            await hub.store.update_outbox_row(
                                row_id, "pending", next_retries, err, next_attempt_ts
                            )

                if pending_rows:
                    await hub.broadcast_state()

            wait_timeout = await hub._compute_outbox_wait_timeout()
            wait_tasks = [
                asyncio.create_task(hub.outbox_wakeup_event.wait()),
                asyncio.create_task(hub.net_online_event.wait()),
                asyncio.create_task(stop_event.wait()),
            ]
            try:
                _done, pending = await asyncio.wait(
                    wait_tasks,
                    timeout=wait_timeout,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for t in pending:
                    t.cancel()
            except asyncio.CancelledError:
                for t in wait_tasks:
                    t.cancel()
                raise
