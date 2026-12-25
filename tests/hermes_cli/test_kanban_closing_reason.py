"""A closed card keeps a reason in ``result``, and a reopened one drops a copied reason."""

from __future__ import annotations

from pathlib import Path

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli import kanban_db_connect as kbc


@pytest.fixture
def kanban_home(tmp_path, monkeypatch):
    """Isolated HERMES_HOME with an empty kanban DB."""
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    kb.init_db()
    return home


def test_summary_only_completion_records_a_result_and_archived_cards_accept_a_backfill(kanban_home):
    with kbc.connect() as conn:
        task_id = kb.create_task(conn, title="t")
        assert kb.complete_task(conn, task_id, summary="shipped the fix")
        assert kb.get_task(conn, task_id).result == "shipped the fix"

        assert kb.archive_task(conn, task_id)
        assert kb.edit_task(conn, task_id, result="backfilled reason")
        assert kb.get_task(conn, task_id).result == "backfilled reason"


def test_reopening_drops_a_copied_result_but_keeps_an_explicit_one(kanban_home):
    with kbc.connect() as conn:
        parent = kb.create_task(conn, title="parent")
        copied = kb.create_task(conn, title="copied", parents=[parent])
        explicit = kb.create_task(conn, title="explicit", parents=[parent])
        assert kb.complete_task(conn, parent, result="done")
        assert kb.complete_task(conn, copied, summary="first attempt")
        assert kb.complete_task(conn, explicit, summary="notes", result="written by hand")
        assert kb.get_task(conn, copied).result == "first attempt"

        kb.invalidate_descendants_for_parent_reopen(conn, parent, author="operator")

        assert kb.get_task(conn, copied).result is None
        assert kb.get_task(conn, explicit).result == "written by hand"
