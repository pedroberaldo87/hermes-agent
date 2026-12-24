"""What a compaction boundary (summary, prune, native checkpoint) invalidates: the repeat-read dedup
caches and the loop guard's repeat counts, both of which describe results no longer in context."""

from __future__ import annotations

import contextlib
from typing import Any


def _reset_read_dedup_caches(task_id: str, *, session_id: str = "") -> None:
    """Advance the file-read and skill_view repeat-read dedup to a fresh generation after a boundary.
    The mtime map is kept: the first read of each unchanged key returns full content compaction may have
    omitted; later reads return stubs, and stub-hit counters restart at the same boundary (#84857).
    The computer_use screenshot dedup is session-keyed and forgets its last frame for the same reason.
    """
    with contextlib.suppress(Exception):
        from tools.builtin.files.tracking import reset_file_dedup
        reset_file_dedup(task_id)
    if session_id:
        with contextlib.suppress(Exception):
            from tools.computer_use.tool import reset_screenshot_dedup
            reset_screenshot_dedup(session_id)
    with contextlib.suppress(Exception):
        from tools.skills_tool import reset_skill_view_dedup
        reset_skill_view_dedup(task_id)


def forget_guardrail_results(agent: Any) -> None:
    """Drop the loop guard's repeat counts: the results they describe left the context."""
    if (guardrails := getattr(agent, "_tool_guardrails", None)) is not None:
        guardrails.forget_results()


def reset_after_native_checkpoint(agent: Any) -> None:
    """The next request drops every item before this checkpoint, so a repeat read must serve content
    again, not an "unchanged" stub (#32106)."""
    forget_guardrail_results(agent)
    # Without a task id the reset would clear every task's caches.
    if task_id := getattr(agent, "_current_task_id", None):
        _reset_read_dedup_caches(task_id, session_id=getattr(agent, "session_id", None) or "")
