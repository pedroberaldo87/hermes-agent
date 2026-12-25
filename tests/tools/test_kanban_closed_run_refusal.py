"""A verdict refused because another actor closed the review run says so.

Regression for #158397: the reviewer got "stale run" / "not in an active review
run" and could not tell a typo from a run someone else had closed.
"""
import json

import pytest


@pytest.fixture
def claimed_review(monkeypatch, tmp_path):
    """A card claimed from ``review``. Returns ``(task_id, run_id)``."""
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    for name in ("HERMES_PROFILE_NAME", "HERMES_SESSION_ID", "HERMES_KANBAN_TASK", "HERMES_KANBAN_RUN_ID"):
        monkeypatch.delenv(name, raising=False)
    from pathlib import Path as _Path
    monkeypatch.setattr(_Path, "home", lambda: tmp_path)

    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    kb._INITIALIZED_PATHS.clear()
    kb.init_db()
    with kbc.connect_closing() as conn:
        tid = kb.create_task(conn, title="guarded export", assignee="builder")
        build = kb.claim_task(conn, tid)
        assert kb.request_review(
            conn, tid, summary="ready", reviewer="reviewer", expected_run_id=build.current_run_id)
        review = kb.claim_review_task(conn, tid)
    return tid, review.current_run_id


@pytest.mark.parametrize("command, outcome", [
    ("request-changes {tid} Needs tests", "changes_requested"),
    ("complete {tid} --force --result approved", "completed"),
])
def test_stale_verdict_names_who_closed_the_run(claimed_review, monkeypatch, command, outcome):
    from hermes_cli.kanban import run_slash
    from tools import kanban_tools as kt

    tid, run_id = claimed_review
    monkeypatch.setenv("HERMES_PROFILE", "orchestrator")
    run_slash(command.format(tid=tid))

    monkeypatch.setenv("HERMES_PROFILE", "reviewer")
    monkeypatch.setenv("HERMES_KANBAN_TASK", tid)
    monkeypatch.setenv("HERMES_KANBAN_RUN_ID", str(run_id))
    for handler, args in (
        (kt._handle_complete, {"summary": "approved"}),
        (kt._handle_request_changes, {"reason": "needs tests"}),
    ):
        error = json.loads(handler(args))["error"]
        assert f"run {run_id} was already closed" in error
        assert f"by {outcome} from orchestrator" in error
