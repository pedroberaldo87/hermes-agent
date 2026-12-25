"""A registry kill logs who asked for it."""

import time

from terminal_backends.process_registry import ProcessRegistry, ProcessSession


def test_a_kill_logs_who_asked_for_it(monkeypatch, caplog):
    registry = ProcessRegistry()
    session = ProcessSession(id="proc_logged", command="echo hello", task_id="session-a", started_at=time.time())
    registry._running[session.id] = session
    monkeypatch.setattr(registry, "_signal_kill", lambda *a, **k: {"status": "killed"})

    with caplog.at_level("INFO", logger="terminal_backends.process_registry"):
        registry.kill_process(session.id, source="slash.stop")

    assert "proc_logged (source=slash.stop, task=session-a" in caplog.text
