"""The quiet ``chat -Q`` turn report a spawner reads."""

from __future__ import annotations

import os
from types import SimpleNamespace

import pytest

import cli
from hermes_cli.quiet_single_query import TURN_REPORT_FILE_ENV, read_turn_report, write_turn_report


def test_quiet_run_forwards_the_turn_exit_reason_into_the_report(tmp_path, monkeypatch):
    for name in ("HERMES_KANBAN_GOAL_MODE", "HERMES_KANBAN_TASK", "HERMES_TURN_AUTHOR"):
        monkeypatch.delenv(name, raising=False)
    path = str(tmp_path / "report.json")
    monkeypatch.setenv(TURN_REPORT_FILE_ENV, path)
    result = {"final_response": "summary", "completed": False, "turn_exit_reason": "max_iterations_reached(1/1)"}
    agent = SimpleNamespace(run_conversation=lambda **kwargs: result, session_id="s-1")

    with pytest.raises(SystemExit) as exc:
        cli._run_quiet_single_query(SimpleNamespace(agent=agent, conversation_history=[], session_id="s-1"), "hello")

    assert exc.value.code == 1
    assert read_turn_report(path, os.getpid())["turn_exit_reason"] == "max_iterations_reached(1/1)"


def test_turn_report_carries_the_typed_turn_exit_reason(tmp_path):
    path = str(tmp_path / "report.json")

    write_turn_report(path, exit_code=1, turn_exit_reason="max_iterations_reached(1/1)")

    assert read_turn_report(path, os.getpid())["turn_exit_reason"] == "max_iterations_reached(1/1)"
