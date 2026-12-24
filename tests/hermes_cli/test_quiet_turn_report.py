"""The quiet ``chat -Q`` turn report a spawner reads."""

from __future__ import annotations

import os

from hermes_cli.quiet_single_query import read_turn_report, write_turn_report


def test_turn_report_carries_the_typed_turn_exit_reason(tmp_path):
    path = str(tmp_path / "report.json")

    write_turn_report(path, exit_code=1, turn_exit_reason="max_iterations_reached(1/1)")

    assert read_turn_report(path, os.getpid())["turn_exit_reason"] == "max_iterations_reached(1/1)"
