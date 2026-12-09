"""Modele Pydantic stricte pentru contractul HTTP API EdgeGuard (Faza 1)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class TelemetryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    gas_raw: int = Field(..., ge=0, le=1023)
    mq_warming_up: bool
    pir: bool
    rfid_uid: str | None = Field(default=None, pattern=r"^[0-9A-Fa-f]{8,14}$")
    temp_c: float | None = Field(default=None, ge=-20.0, le=80.0)
    hum_pct: float | None = Field(default=None, ge=0.0, le=100.0)
    hw_relay: bool | None = None
    hw_gas_alarm: bool | None = None


class TelemetryOut(BaseModel):
    ok: Literal[True] = True
    alarm: bool
    relay: bool
    relay_cmd: str | None = None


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


class RelayControlIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["UNLOCK", "HOLD_OPEN", "LOCK"]
    duration_ms: int = Field(default=10000, ge=1000, le=60000)


class RfidCardAddIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    uid: str = Field(..., pattern=r"^[0-9A-Fa-f]{8,14}$")
    label: str = Field(..., min_length=1, max_length=64)
    role: Literal["parent", "caregiver", "senior"]


class RfidCardDeleteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    uid: str = Field(..., pattern=r"^[0-9A-Fa-f]{8,14}$")
