"""Machine wake-ups must not run ahead of a queued user prompt, nor lose a refused Kanban batch (#150584)."""

from __future__ import annotations

import threading

from tui_gateway import server


def test_a_machine_turn_yields_to_a_queued_user_prompt(monkeypatch):
    submitted: list = []
    monkeypatch.setattr(server, "_collect_kanban_notifications", lambda session: [])
    monkeypatch.setattr(server, "_emit", lambda *a, **k: None)
    monkeypatch.setattr(server, "_run_prompt_submit", lambda *a, **k: submitted.append(a) or True)
    session = {"history_lock": threading.RLock(), "running": False, "queued_prompt": {"text": "hi"},
               "_kanban_pending": ["card done"]}

    server._notif_poll_kanban("sid", session)
    assert not submitted
    assert session["running"] is False
    assert session["_kanban_pending"] == ["card done"]

    session["queued_prompt"] = None
    server._notif_poll_kanban("sid", session)
    assert len(submitted) == 1


def test_a_refused_kanban_batch_stays_pending_and_is_not_painted_as_an_error(monkeypatch):
    seen: list = []
    monkeypatch.setattr(server, "_collect_kanban_notifications", lambda session: [])
    monkeypatch.setattr(server, "_emit", lambda *a, **k: None)
    monkeypatch.setattr(server, "_run_prompt_submit", lambda *a, **k: seen.append(k) and False)
    session = {"history_lock": threading.RLock(), "running": False, "_kanban_pending": ["card done"]}

    server._notif_poll_kanban("sid", session)

    assert seen[0]["report_ownership_refusal"] is False
    assert session["_kanban_pending"] == ["card done"]
    assert session["running"] is False
