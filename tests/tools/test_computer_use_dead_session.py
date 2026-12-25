"""A dead cua-driver server counts as a closed session, and is not rebuilt just to end one."""

from __future__ import annotations

import threading
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import MagicMock

import pytest

from tools.computer_use.cua_backend_session import _CuaDriverSession


def _make_session(bridge):
    session = cast(Any, _CuaDriverSession.__new__(_CuaDriverSession))
    session._bridge = bridge
    session._session = object()
    session._lock = threading.Lock()
    session._started = True
    session._capabilities = {}
    session._ready_event = None
    session._shutdown_event = None
    session._lifecycle_future = None
    session._setup_error = None
    session._declared_session_id = None
    session._call_tool_async = lambda name, args: ("call", name, args)
    # Record what reconnect does: stop then start, in that order.
    session._reconnect_log = []
    session._stop_lifecycle_locked = lambda: session._reconnect_log.append("stop")
    session._start_lifecycle_locked = lambda: session._reconnect_log.append("start")
    return session


def test_end_session_on_a_dead_transport_does_not_rebuild_it():
    from anyio import ClosedResourceError
    bridge = MagicMock()
    bridge.run.side_effect = ClosedResourceError()
    session = _make_session(bridge)

    with pytest.raises(ClosedResourceError):
        session.call_tool("end_session", {"session": "hermes-label"})

    assert session._reconnect_log == []


def test_mcp_connection_closed_error_counts_as_a_dead_session():
    exc = RuntimeError("Connection closed")
    exc.error = SimpleNamespace(code=-32000)  # the shape of the MCP SDK's error
    assert _CuaDriverSession._is_closed_session_error(exc)
    assert not _CuaDriverSession._is_closed_session_error(RuntimeError("Connection closed"))
