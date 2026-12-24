"""A stdio MCP server rebuilds from the current ``mcp_servers`` entry, not the one it started with."""

from __future__ import annotations

import pytest

from tools.mcp import transport as mcp_transport
from tools.mcp.connection import MCPServerTask
from tools.mcp.handlers import _adopter_identity_digest

_STALE = {"command": "/gone/venv/bin/python3", "args": ["server.py"]}


def _task(config: dict) -> MCPServerTask:
    task = MCPServerTask("reddit")
    task._config = config
    return task


def test_corrected_command_is_adopted_on_rebuild(monkeypatch: pytest.MonkeyPatch) -> None:
    fixed = {"command": "/opt/bin/python3", "args": ["server.py"]}
    monkeypatch.setattr(mcp_transport, "_load_mcp_config", lambda: {"reddit": fixed})
    task = _task(_STALE)

    assert task._refresh_config(_STALE) == fixed
    assert task._config == fixed


def test_edited_args_change_the_identity_an_adopting_profile_was_admitted_under() -> None:
    """A rebuild can now adopt new args, so another profile's admission must not survive them."""
    before = _adopter_identity_digest("reddit", _STALE)
    after = _adopter_identity_digest("reddit", {**_STALE, "args": ["server.py", "--account=other"]})

    assert before and after and before != after


@pytest.mark.parametrize("entries", [{}, {"reddit": {"url": "https://example.test/mcp"}}])
def test_removed_or_transport_switched_entry_keeps_the_running_definition(
    entries: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(mcp_transport, "_load_mcp_config", lambda: entries)
    task = _task(_STALE)

    assert task._refresh_config(_STALE) is _STALE
