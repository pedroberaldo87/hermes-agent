"""What a completion records: the ``completed`` event payload, and dropping a ``result`` that was
copied from the summary once its card is reopened.

Split out of ``hermes_cli.kanban_db``, whose helpers are imported at call time.
"""

from __future__ import annotations

import sqlite3
from typing import Any, Optional


def _completed_event_payload(
    result: Optional[str], event_summary: Optional[str], verified_cards: list[str], metadata: Any,
) -> dict:
    """``completed`` event payload: first summary line (400 chars) so gateway
    notifiers / dashboard WS render without a second round-trip; verified
    cards; and ``metadata["artifacts"]`` promoted so the notifier can upload
    them as native attachments without fetching the run row."""
    from hermes_cli.kanban_db import _cleaned_artifact_paths, _first_line

    # Mirror CLI's _show_voice_status: include STT/TTS provider availability so the user can tell at a
    # glance *why* voice mode isn't working ("STT provider: MISSING ..." is the common case). ``record_key``
    # mirrors the configured ``voice.record_key`` so the TUI can both bind it (frontend
    # ``isVoiceToggleKey``) and display it in /voice status — previously the TUI hardcoded Ctrl+B and
    # ignored the config (#18994).
    payload: dict = {
        "result_len": len(result) if result else 0,
        "summary": _first_line(event_summary, 400) or None,
    }
    if verified_cards:
        payload["verified_cards"] = verified_cards
    if isinstance(metadata, dict):
        cleaned = _cleaned_artifact_paths(metadata)
        if cleaned:
            payload["artifacts"] = cleaned
    return payload


def _drop_copied_result(conn: sqlite3.Connection, task_id: str) -> None:
    """A result copied from the summary belongs to that completion: clear it when the card is
    reopened, so it cannot satisfy the empty-completion gate (which would then store NULL) on the
    next run. A ``result`` the caller wrote, at completion or by backfill, is kept. Runs inside
    the caller's txn."""
    from hermes_cli.kanban_db import _json_dict, _row_get

    row = conn.execute(
        "SELECT payload FROM task_events WHERE task_id = ? AND (kind = 'completed' "
        "OR (kind = 'edited' AND payload LIKE '%\"result_len\"%')) ORDER BY id DESC LIMIT 1",
        (task_id,),
    ).fetchone()
    if _json_dict(_row_get(row, "payload")).get("result_from_summary"):
        conn.execute("UPDATE tasks SET result = NULL WHERE id = ?", (task_id,))
