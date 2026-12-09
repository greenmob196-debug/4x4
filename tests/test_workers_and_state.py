"""Teste pentru workers.py (watchdog stale->offline, backoff alert_outbox), runtime_state.json și seconds_since_activity."""

from __future__ import annotations

import asyncio
import importlib
import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from tests.conftest import FakeMonotonicClock, REPO_ROOT


def _active_workers() -> Any:
    return importlib.import_module("edgeguard.workers")


async def _run_single_loop_iteration(
    loop_coro_factory: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Rulează exact o iterație a unei bucle async care așteaptă pe stop_event via asyncio.wait_for."""
    workers = _active_workers()
    stop_event = asyncio.Event()

    async def _stop_after_first_wait(_awaitable: Any, timeout: float = 0.0) -> None:
        if hasattr(_awaitable, "close"):
            _awaitable.close()
        stop_event.set()
        raise asyncio.TimeoutError

    monkeypatch.setattr(workers.asyncio, "wait_for", _stop_after_first_wait)
    await loop_coro_factory(stop_event)


async def test_watchdog_transitions_online_to_stale_to_offline_and_recovers(
    hub_module: Any,
    fake_clock: FakeMonotonicClock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Watchdog: online -> stale la 50% (fără alertă) -> offline la 100% (warning) -> recovered la reluare."""
    workers = _active_workers()
    h = hub_module.hub
    assert h.current_watchdog_timeout() == 25.0  # production_watchdog_seconds din profiles.json

    # 1. Primim telemetrie -> nodul devine online
    await h.process_telemetry(
        hub_module.TelemetryIn(
            gas_raw=140,
            mq_warming_up=False,
            pir=False,
            rfid_uid=None,
            temp_c=23.0,
        )
    )
    assert h.node_status == "online"

    # 2. Avansăm la jumătatea timeout-ului (12.5s) -> STALE fără alertă
    fake_clock.advance(12.5)
    await _run_single_loop_iteration(
        lambda ev: workers.monitor_watchdog_and_inactivity_loop(h, ev),
        monkeypatch,
    )
    assert h.node_status == "stale"
    assert h.alarm_active is False
    events_stale = await hub_module.store.get_recent_events(limit=20)
    assert not any(ev["rule"] == "node_watchdog" for ev in events_stale)

    # 3. Avansăm peste timeout complet (+13.5s -> total 26s >= 25s) -> OFFLINE cu alertă warning
    fake_clock.advance(13.5)
    await _run_single_loop_iteration(
        lambda ev: workers.monitor_watchdog_and_inactivity_loop(h, ev),
        monkeypatch,
    )
    assert h.node_status == "offline"
    assert h.alarm_active is True
    assert h.alarm_level == "warning"
    assert h.relay_active is False
    events_offline = await hub_module.store.get_recent_events(limit=20)
    assert any(ev["rule"] == "node_watchdog" and ev["severity"] == "warning" for ev in events_offline)

    # 4. Reluarea telemetriei -> revine online și loghează node_watchdog_recovered
    fake_clock.advance(2.0)
    await h.process_telemetry(
        hub_module.TelemetryIn(
            gas_raw=142,
            mq_warming_up=False,
            pir=False,
            rfid_uid=None,
            temp_c=23.1,
        )
    )
    assert h.node_status == "online"
    events_rec = await hub_module.store.get_recent_events(limit=20)
    assert any(ev["rule"] == "node_watchdog_recovered" for ev in events_rec)


async def test_outbox_exponential_backoff_and_max_retries_failure(
    hub_module: Any,
    fake_clock: FakeMonotonicClock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Outbox aplică backoff exponențial (30s, 60s, 120s...), respectă next_attempt_at și marchează failed la max_retries."""
    workers = _active_workers()
    h = hub_module.hub
    assert h.outbox_max_retries() == 5
    assert h.outbox_retry_backoff_sec() == 30.0
    assert h.compute_outbox_backoff_sec(1) == 30.0
    assert h.compute_outbox_backoff_sec(2) == 60.0
    assert h.compute_outbox_backoff_sec(3) == 120.0
    assert h.compute_outbox_backoff_sec(10) == 900.0  # plafonat la OUTBOX_MAX_BACKOFF_SEC

    fake_wall = {"now": 1_700_000_000.0}
    monkeypatch.setattr(workers.time, "time", lambda: fake_wall["now"])
    monkeypatch.setattr(hub_module.store, "_sync_fetch_pending_outbox_orig", None, raising=False)
    monkeypatch.setattr(workers, "TELEGRAM_BOT_TOKEN", "dummy-token")
    monkeypatch.setattr(workers, "TELEGRAM_CHAT_ID", "123456")

    h.uplink_online = True
    h.telegram_enabled = True
    row_id = await hub_module.store.enqueue_outbox("Test alert backoff", None)

    async def _always_503(_client: httpx.AsyncClient, _row: dict[str, Any]) -> tuple[str, str]:
        return "pending", "Telegram HTTP 503"

    monkeypatch.setattr(h, "_send_telegram_row", _always_503)

    # Rulează 1 iterație a worker-ului outbox
    stop_event = asyncio.Event()
    orig_wait = workers.asyncio.wait

    async def _stop_after_one_pass(tasks: Any, timeout: float = 0.0, return_when: Any = None) -> Any:
        stop_event.set()
        return await orig_wait(tasks, timeout=0.05, return_when=return_when)

    monkeypatch.setattr(workers.asyncio, "wait", _stop_after_one_pass)
    await workers.alert_outbox_worker_loop(h, stop_event)

    # După primul eșec: retry_count=1, next_attempt_at ~ now + 30s, nu mai e scadent imediat
    stats1 = await hub_module.store.get_outbox_stats()
    assert stats1["pending_count"] == 1
    assert stats1["failed_count"] == 0
    assert stats1["last_error"] == "Telegram HTTP 503"

    next_attempt = await hub_module.store.get_next_outbox_attempt()
    assert next_attempt is not None
    assert abs(next_attempt - (fake_wall["now"] + 30.0)) < 1.0
    assert await hub_module.store.fetch_pending_outbox(limit=10) == []

    # Verifică compute_outbox_wait_timeout când mai sunt 4s până la scadență
    h._outbox_retry_due_mono[row_id] = fake_clock.now + 4.0
    wait_sec = await workers.compute_outbox_wait_timeout(h)
    assert 3.5 <= wait_sec <= 4.5

    # Avansează ceasul real în viitor și duce retry-urile până la max_retries=5 -> status='failed'
    for expected_retry in range(2, 6):
        fake_wall["now"] += 1000.0
        fake_clock.advance(1000.0)
        # Actualizăm explicit next_attempt_at în trecut pentru SQLite fetch_pending_outbox (folosește time.time())
        due_rows = await hub_module.store.fetch_pending_outbox(limit=10)
        assert len(due_rows) == 1
        stop_ev = asyncio.Event()

        async def _stop_pass(tasks: Any, timeout: float = 0.0, return_when: Any = None, _ev: asyncio.Event = stop_ev) -> Any:
            _ev.set()
            return await orig_wait(tasks, timeout=0.05, return_when=return_when)

        monkeypatch.setattr(workers.asyncio, "wait", _stop_pass)
        await workers.alert_outbox_worker_loop(h, stop_ev)

        stats = await hub_module.store.get_outbox_stats()
        if expected_retry < 5:
            assert stats["pending_count"] == 1
            assert stats["failed_count"] == 0
        else:
            assert stats["pending_count"] == 0
            assert stats["failed_count"] == 1


async def test_send_telegram_row_status_mapping(
    hub_module: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """send_telegram_row: 200 -> sent, 400 -> failed, 429/502 -> pending."""
    workers = _active_workers()
    monkeypatch.setattr(workers, "TELEGRAM_BOT_TOKEN", "bot-token")
    monkeypatch.setattr(workers, "TELEGRAM_CHAT_ID", "9999")

    cases = [
        (200, "sent"),
        (400, "failed"),
        (429, "pending"),
        (502, "pending"),
    ]
    for status_code, expected_state in cases:
        transport = httpx.MockTransport(lambda _req, code=status_code: httpx.Response(code, json={"ok": code == 200}))
        async with httpx.AsyncClient(transport=transport) as client:
            state, err = await workers.send_telegram_row(
                client,
                {"id": 1, "message": "EdgeGuard test", "snapshot_path": None},
            )
        assert state == expected_state
        if expected_state == "sent":
            assert err is None
        else:
            assert err == f"Telegram HTTP {status_code}"


async def test_runtime_state_atomic_persistence_and_reload(
    hub_module: Any,
    fake_clock: FakeMonotonicClock,
    tmp_path: Path,
) -> None:
    """Starea runtime (profil, demo_mode, policy, gas_threshold_override) se persistă atomic și se reîncarcă fără a modifica profiles.json."""
    profiles_file = REPO_ROOT / "profiles.json"
    profiles_before = profiles_file.read_bytes()

    h = hub_module.hub
    h.active_profile = "child"
    h.demo_mode = True
    h.telegram_enabled = False
    h.alert_media_policy = "snapshot_on_critical"
    await h.save_runtime_state()

    await h.process_telemetry(
        hub_module.TelemetryIn(
            gas_raw=210,
            mq_warming_up=False,
            pir=False,
            rfid_uid=None,
            temp_c=23.0,
        )
    )
    cal = await h.calibrate_mq(force=False)
    assert cal["gas_threshold"] == 360

    state_file = tmp_path / "runtime_state.json"
    assert state_file.is_file()
    persisted = json.loads(state_file.read_text(encoding="utf-8"))
    assert persisted["active_profile"] == "child"
    assert persisted["demo_mode"] is True
    assert persisted["telegram_enabled"] is False
    assert persisted["alert_media_policy"] == "snapshot_on_critical"
    assert persisted["gas_threshold_override"]["child"] == 360

    # Reinstanțiere EdgeGuardHub -> trebuie să încarce exact starea persistată
    reloaded = hub_module.EdgeGuardHub(hub_module.store)
    assert reloaded.active_profile == "child"
    assert reloaded.demo_mode is True
    assert reloaded.telegram_enabled is False
    assert reloaded.alert_media_policy == "snapshot_on_critical"
    assert reloaded.current_gas_threshold() == 360
    assert reloaded.current_watchdog_timeout() == 12.0

    # profiles.json versionat rămâne neatins
    assert profiles_file.read_bytes() == profiles_before


async def test_ws_snapshot_exposes_server_seconds_since_activity(
    hub_module: Any,
    fake_clock: FakeMonotonicClock,
) -> None:
    """build_ws_snapshot trimite seconds_since_activity calculat pe server și resetat la PIR/Vision."""
    h = hub_module.hub
    fake_clock.advance(42.5)
    snap1 = await h.build_ws_snapshot()
    assert snap1["seconds_since_activity"] == 42.5

    # PIR activ resetează last_activity_mono
    await h.process_telemetry(
        hub_module.TelemetryIn(
            gas_raw=140,
            mq_warming_up=False,
            pir=True,
            rfid_uid=None,
            temp_c=22.0,
        )
    )
    snap2 = await h.build_ws_snapshot()
    assert snap2["seconds_since_activity"] == 0.0
