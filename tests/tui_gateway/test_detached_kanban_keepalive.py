"""A detached Desktop session with a kanban card in flight must survive the reapers: its notification
poller is the only thing that delivers the card's completion."""

import importlib
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest


@pytest.fixture()
def server(tmp_path, monkeypatch):
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("HERMES_HOME", str(home))
    with patch.dict("sys.modules", {"hermes_cli.env_loader": MagicMock(), "hermes_cli.banner": MagicMock()}):
        yield importlib.import_module("tui_gateway.server")


def test_in_flight_kanban_card_keeps_its_session_until_it_is_blocked(server):
    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    from hermes_cli import kanban_db_notify as kbn

    session = {"session_key": "desk-session"}
    assert server._session_owns_live_wakeup_schedule(session) is False
    with kbc.connect_closing() as conn:
        task_id = kb.create_task(conn, title="card", assignee="worker")
        kbn.add_notify_sub(conn, task_id=task_id, platform="tui", chat_id="desk-session")
    assert server._session_owns_live_wakeup_schedule(session) is True

    with kbc.connect_closing() as conn, kb.write_txn(conn):
        conn.execute("UPDATE tasks SET status = 'blocked' WHERE id = ?", (task_id,))
    assert server._session_owns_live_wakeup_schedule(session) is False


def test_an_unreadable_board_does_not_hide_a_card_on_another(server):
    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_boards as kbb
    from hermes_cli import kanban_db_connect as kbc
    from hermes_cli import kanban_db_notify as kbn

    kbb.create_board("side")
    with kbc.connect_closing(board="side") as conn:
        task_id = kb.create_task(conn, title="card", assignee="worker", board="side")
        kbn.add_notify_sub(conn, task_id=task_id, platform="tui", chat_id="desk-session")
    # ``default`` is scanned first.
    kb.kanban_db_path("default").write_bytes(b"not a database" * 100)
    assert server._session_owns_live_wakeup_schedule({"session_key": "desk-session"}) is True
