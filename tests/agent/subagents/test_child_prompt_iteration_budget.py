"""A child under a finite delegation.max_iterations is told the cap; an unlimited one is not."""

import sys

from agent.subagents.progress import _build_child_system_prompt


def test_finite_cap_is_disclosed_and_unlimited_is_not():
    capped = _build_child_system_prompt(max_iterations=80)
    assert "at most 80 model turns" in capped
    assert "ITERATION BUDGET" not in _build_child_system_prompt(max_iterations=sys.maxsize)
    assert "ITERATION BUDGET" not in _build_child_system_prompt()
