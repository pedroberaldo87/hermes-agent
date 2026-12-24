"""Messaging ``/stop`` must not let the process it stopped start another turn (#165877)."""

import pytest

from gateway.stop_processes import stop_chat_processes
from terminal_backends.process_registry import process_registry


@pytest.mark.asyncio
@pytest.mark.parametrize("status,silenced", [("killed", True), ("error", False)])
async def test_stop_suppresses_completion_only_for_processes_it_stopped(monkeypatch, status, silenced):
    pid = f"proc_stop_{status}"
    seen_at_signal = []

    def fake_kill(session_id, **kwargs):
        # The reader may publish the exit from here on, so the mark must already be in place.
        seen_at_signal.append(process_registry.is_completion_consumed(session_id))
        return {"status": status}

    monkeypatch.setattr(process_registry, "kill_process", fake_kill)
    try:
        assert await stop_chat_processes(frozenset({pid})) == int(silenced)
        assert seen_at_signal == [True]
        assert process_registry.is_completion_consumed(pid) is silenced
    finally:
        process_registry._completion_consumed.discard(pid)
