"""Window discovery when the cua-driver reports no window on screen."""

from unittest.mock import MagicMock

import pytest

from tools.computer_use import cua_backend
from tools.computer_use.cua_backend_capture import _select_capture_target

_OFF_SCREEN = {"app_name": "Notes", "pid": 200, "window_id": 9, "is_on_screen": False, "z_index": 1}


def _reply(rows):
    return {"data": "", "images": [], "isError": False, "structuredContent": {"windows": rows}}


def _backend(monkeypatch, *, locked=None, mcp=(), cli=()):
    """Each transport answers the filtered read with nothing and the unfiltered one with its rows."""
    monkeypatch.setattr(cua_backend, "_linux_session_locked", lambda: locked)
    backend = cua_backend.CuaDriverBackend()
    backend._session = MagicMock()
    backend._session.call_tool.side_effect = lambda name, args: _reply([] if args["on_screen_only"] else list(mcp))
    backend._session._call_tool_via_cli.side_effect = (
        lambda name, args, timeout: _reply([] if args["on_screen_only"] else list(cli)))
    return backend


@pytest.mark.parametrize("transport", ["mcp", "cli"])
def test_list_windows_retries_unfiltered_when_nothing_is_on_screen(monkeypatch, transport):
    backend = _backend(monkeypatch, **{transport: [_OFF_SCREEN]})

    assert [(w["window_id"], w["off_screen"]) for w in backend.list_windows()] == [(9, True)]


def test_list_windows_stays_empty_on_a_locked_session(monkeypatch):
    backend = _backend(monkeypatch, locked=True, mcp=[_OFF_SCREEN], cli=[_OFF_SCREEN])

    assert backend.list_windows() == []


def test_capture_target_skips_the_driver_window_when_all_are_off_screen(monkeypatch):
    driver = {**_OFF_SCREEN, "app_name": "Cua Driver", "window_id": 1, "z_index": 2}
    backend = _backend(monkeypatch, mcp=[driver, _OFF_SCREEN])

    assert _select_capture_target(backend.list_windows(), app_requested=False)["window_id"] == 9
