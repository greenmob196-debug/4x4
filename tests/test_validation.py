"""Teste de validare Pydantic (contract strict Faza 1) pentru /api/telemetry."""

from __future__ import annotations

from typing import Any, Callable

import pytest

from tests.conftest import TEST_API_KEY


@pytest.mark.parametrize(
    ("label", "payload"),
    [
        (
            "gas_raw peste 1023",
            {
                "gas_raw": 1024,
                "mq_warming_up": False,
                "pir": False,
                "rfid_uid": None,
                "temp_c": 22.0,
            },
        ),
        (
            "camp in plus nepermis",
            {
                "gas_raw": 200,
                "mq_warming_up": False,
                "pir": False,
                "rfid_uid": None,
                "temp_c": 22.0,
                "extra_field": "interzis",
            },
        ),
        (
            "rfid_uid invalid XYZ",
            {
                "gas_raw": 200,
                "mq_warming_up": False,
                "pir": False,
                "rfid_uid": "XYZ",
                "temp_c": 22.0,
            },
        ),
    ],
)
async def test_telemetry_validation_rejects_invalid_payloads(
    make_client: Callable[[str, int], Any],
    label: str,
    payload: dict[str, Any],
) -> None:
    """Payload-urile care încalcă schema strictă TelemetryIn trebuie să întoarcă HTTP 422."""
    async with make_client("192.168.4.20", 1234) as client:
        resp = await client.post(
            "/api/telemetry",
            json=payload,
            headers={"X-API-Key": TEST_API_KEY},
        )
        assert resp.status_code == 422, f"Caz eșuat ({label}): {resp.text}"
