"""``TERMINAL_TIMEOUT=0`` must not make every command expire immediately."""

import pytest

from terminal_backends.process_registry_wait import max_wait_timeout
from tools import terminal_tool


@pytest.mark.parametrize("raw", ["0", "-5"])
def test_nonpositive_terminal_timeout_uses_default(monkeypatch, raw):
    monkeypatch.setenv("TERMINAL_ENV", "local")
    monkeypatch.setenv("TERMINAL_TIMEOUT", raw)

    assert terminal_tool._get_env_config()["timeout"] == 180
    assert terminal_tool._terminal_deadline_floor({}) == 180.0
    assert max_wait_timeout() == 180
