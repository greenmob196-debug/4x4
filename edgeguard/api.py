"""Aplicația FastAPI EdgeGuard: lifespan, middleware strict IP + X-API-Key și rute HTTP/WS."""

from __future__ import annotations

import asyncio
import time
from contextlib import asynccontextmanager
from typing import Any

import httpx
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response

from edgeguard.config import (
    CONTROL_EXACT_PATHS,
    FORBIDDEN_ROOT_INDEX_HTML,
    INDEX_HTML_PATH,
    KIOSK_DEFAULT_HTML_PATH,
    VISION_LATEST_FRAME_ENDPOINT,
    is_loopback_ip,
    is_telemetry_ip_allowed,
    logger,
    utc_now_iso,
    verify_api_key,
)
from edgeguard.models import (
    CalibrateMqIn,
    DemoModeUpdateIn,
    PolicyUpdateIn,
    ProfileUpdateIn,
    RelayControlIn,
    RfidCardAddIn,
    RfidCardDeleteIn,
    TelemetryIn,
    TelemetryOut,
    VisionIn,
    VisionOut,
)
from edgeguard.rules import EdgeGuardHub
from edgeguard.store import SQLiteStore

# =============================================================================
# Singleton Runtime Instances & FastAPI Lifespan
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


# =============================================================================
# Strict Access Control Middleware (IP + Constant-Time X-API-Key)
# =============================================================================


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
    for candidate in (INDEX_HTML_PATH, KIOSK_DEFAULT_HTML_PATH):
        try:
            resolved = candidate.resolve()
        except OSError:
            continue
        if resolved == FORBIDDEN_ROOT_INDEX_HTML:
            logger.warning(
                "Refuz servirea %s (intrare Vite din rădăcină); fallback către %s",
                candidate,
                KIOSK_DEFAULT_HTML_PATH,
            )
            continue
        if resolved.is_file():
            return FileResponse(str(resolved), media_type="text/html")
    return HTMLResponse(
        content="<!doctype html><html><body><h1>EdgeGuard Core Hub</h1><p>Așteptare kiosk/index.html.</p></body></html>",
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


@app.post("/api/telemetry", response_model=TelemetryOut, response_model_exclude_none=True)
async def post_telemetry(request: Request, payload: TelemetryIn) -> TelemetryOut:
    client_host = request.client.host if request.client else None
    hub.record_ap_client(client_host)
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
    hub.last_activity_mono = time.monotonic()
    await hub.save_runtime_state()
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
    await hub.save_runtime_state()
    inact_sec = int(hub.current_inactivity_threshold())
    wd_sec = int(hub.current_watchdog_timeout())
    await store.insert_event(
        rule="demo_mode_changed",
        severity="info",
        message=(
            f"Demo Mode ACTIVAT (inactivitate {inact_sec}s, Watchdog {wd_sec}s)."
            if body.demo_mode
            else f"Demo Mode DEZACTIVAT (praguri producție, Watchdog {wd_sec}s)."
        ),
        acknowledged=True,
    )
    await hub.broadcast_state()
    return {
        "ok": True,
        "demo_mode": hub.demo_mode,
        "watchdog_timeout_sec": wd_sec,
        "inactivity_threshold_sec": inact_sec,
    }


@app.post("/api/policy")
async def post_policy(body: PolicyUpdateIn) -> dict[str, Any]:
    if body.alert_media_policy is not None:
        hub.alert_media_policy = body.alert_media_policy
    if body.telegram_enabled is not None:
        hub.telegram_enabled = body.telegram_enabled
    await hub.save_runtime_state()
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


@app.post("/api/relay")
async def post_relay_control(body: RelayControlIn) -> dict[str, Any]:
    return await hub.control_relay(action=body.action, duration_ms=body.duration_ms)


@app.post("/api/rfid/add")
async def post_rfid_add(body: RfidCardAddIn) -> dict[str, Any]:
    return await hub.add_rfid_card(uid_raw=body.uid, label=body.label, role=body.role)


@app.post("/api/rfid/delete")
async def post_rfid_delete(body: RfidCardDeleteIn) -> dict[str, Any]:
    return await hub.delete_rfid_card(uid_raw=body.uid)


@app.get("/api/vision/frame")
async def get_vision_frame() -> Response:
    """Proxy local RAM-only către http://127.0.0.1:8001/latest.jpg (timeout 1.5s, zero disc)."""
    timeout = httpx.Timeout(1.5)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(VISION_LATEST_FRAME_ENDPOINT)
            if resp.status_code == 200 and resp.content:
                return Response(
                    content=resp.content,
                    media_type="image/jpeg",
                    headers={"Cache-Control": "no-store"},
                )
    except Exception as exc:
        logger.debug("Proxy /api/vision/frame indisponibil: %s", exc)
    return JSONResponse(
        status_code=503,
        content={"detail": "Cadru cameră indisponibil momentan (vision.py)."},
    )


@app.post("/api/vision/snapshot")
async def post_vision_snapshot() -> Any:
    """Declanșează un snapshot manual pe disc prin serviciul local vision.py (:8001)."""
    path = await hub._request_snapshot_nonblocking("manual_kiosk", "info")
    if path is None:
        return JSONResponse(
            status_code=503,
            content={"ok": False, "detail": "Snapshot indisponibil (verifică vision.py)."},
        )
    await store.insert_event(
        rule="manual_snapshot",
        severity="info",
        message=f"Snapshot manual capturat din Kiosk: {path}",
        acknowledged=True,
        details={"snapshot_path": path},
    )
    await hub.broadcast_state()
    return {"ok": True, "snapshot_path": path}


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
