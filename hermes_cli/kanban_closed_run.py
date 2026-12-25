"""Refusal text for a kanban verdict whose run was already closed."""

from __future__ import annotations

import sqlite3
import time
from typing import Optional


def describe_closed_run(conn: sqlite3.Connection, task_id: str, run_id: Optional[int]) -> Optional[str]:
    """Why a verdict for ``run_id`` is stale: when and how that run was closed, and by whom
    where the closing event records it. ``None`` when the run is unknown or still open."""
    # Lazy so tools.kanban_tools can import this module at top without loading kanban_db.
    from hermes_cli import kanban_db as kb

    if run_id is None:
        return None
    run = conn.execute(
        "SELECT outcome, ended_at FROM task_runs WHERE id = ? AND task_id = ?",
        (int(run_id), task_id),
    ).fetchone()
    if run is None or run["ended_at"] is None:
        return None
    outcome = run["outcome"] or "closed"
    event = kb._latest_event(conn, task_id, outcome, int(run_id))
    actor = kb._json_dict(kb._row_get(event, "payload")).get("actor")
    when = time.strftime("%Y-%m-%d %H:%M", time.localtime(run["ended_at"]))
    by = f" from {actor}" if actor else ""
    return (f"run {run_id} was already closed at {when} by {outcome}{by}; "
            f"post your notes as a comment")
