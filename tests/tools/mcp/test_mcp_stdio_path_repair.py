"""A literal ``$PATH`` inherited by Hermes does not reach MCP stdio servers. Regression for #30369."""

from __future__ import annotations

import pytest

from tools.mcp.transport import _build_safe_env


@pytest.mark.platforms("posix")
def test_unexpanded_path_reference_is_replaced_by_system_dirs(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", "/opt/tools/bin:$PATH:${PATH}")
    assert _build_safe_env(None)["PATH"] == "/opt/tools/bin:/usr/bin:/bin"


@pytest.mark.platforms("posix")
def test_healthy_path_is_passed_through_unchanged(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", "/opt/tools/bin:/opt/tools/bin")
    assert _build_safe_env(None)["PATH"] == "/opt/tools/bin:/opt/tools/bin"
