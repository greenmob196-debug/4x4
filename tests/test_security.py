"""Teste de securitate pentru validarea căilor snapshot (path traversal)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest


@pytest.mark.parametrize(
    "malicious_path",
    [
        "/var/lib/edge_guard/snapshots/../../etc/passwd",
        "/mnt/ssd/snapshots/../../../etc/shadow",
        "/etc/passwd",
        "",
        None,
    ],
)
def test_is_safe_snapshot_path_blocks_traversal(
    hub_module: Any,
    malicious_path: str | None,
) -> None:
    """Căile cu path traversal sau în afara directoarelor permise trebuie respinse (None)."""
    assert hub_module.is_safe_snapshot_path(malicious_path) is None


def test_is_safe_snapshot_path_accepts_allowed_snapshot(hub_module: Any) -> None:
    """Un fișier valid din /var/lib/edge_guard/snapshots trebuie acceptat."""
    valid = "/var/lib/edge_guard/snapshots/snap_20261209_120000.jpg"
    resolved = hub_module.is_safe_snapshot_path(valid)
    assert resolved == Path(valid).resolve(strict=False)
