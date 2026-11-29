"""A signal-driven gateway restart leaves an append-only record of the exiting life.

The lifecycle sentinel (``state/gateway.lifecycle.json``) is single-life state: in a SIGUSR1
restart the replacement claims it while the old process is still tearing down, so the old
life's ``mark_exited`` never writes it, and nothing says afterwards why that life ended nor
who asked (the kernel never reports the sender of SIGUSR1).

These tests enter through the requester (``hermes_cli.gateway._graceful_restart_via_sigusr1``)
and the exit path (``gateway.lifecycle_ledger.mark_exited``), and look for the record in any
JSON-lines file under HERMES_HOME, never in the sentinel.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import hermes_cli.gateway as gateway_cli
from gateway.lifecycle_ledger import get_lifecycle_sentinel_path, mark_exited

_REPLACEMENT_PID = 2 ** 22 + 4242  # the new life that already claimed the sentinel


def _home() -> Path:
    return Path(os.environ["HERMES_HOME"])


def _records(home: Path) -> list[dict]:
    """Every JSON object line in an append-only file under ``home`` (the sentinel excluded)."""
    sentinel = get_lifecycle_sentinel_path(home)
    found: list[dict] = []
    for path in sorted(home.rglob("*")):
        if not path.is_file() or path == sentinel or path.suffix not in (".jsonl", ".log"):
            continue
        for line in path.read_text(encoding="utf-8-sig", errors="replace").splitlines():
            try:
                record = json.loads(line)
            except ValueError:
                continue
            if isinstance(record, dict):
                found.append(record)
    return found


def _replacement_claims_the_sentinel(home: Path) -> None:
    path = get_lifecycle_sentinel_path(home)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"phase": "running", "pid": _REPLACEMENT_PID}), encoding="utf-8")


def test_a_signal_restart_records_the_exiting_life_and_who_asked(monkeypatch) -> None:
    home = _home()
    me = os.getpid()
    signals: list[tuple[int, int]] = []
    monkeypatch.setattr(os, "kill", lambda pid, sig: signals.append((pid, sig)))
    monkeypatch.setattr(gateway_cli, "_wait_for_pid_exit", lambda pid, timeout, on_progress=None: True)

    # The requester asks this process to restart; the replacement then claims the sentinel
    # before the old life finishes tearing down, and the old life exits with the restart code.
    assert gateway_cli._graceful_restart_via_sigusr1(me, 5.0) is True
    assert [pid for pid, _sig in signals] == [me]
    _replacement_claims_the_sentinel(home)
    mark_exited(75, reason="service_restart")

    mine = [r for r in _records(home) if r.get("pid") == me and r.get("exit_code") == 75]
    assert mine, "no record of the exiting life survived the replacement's claim on the sentinel"
    assert mine[-1].get("exit_reason") == "service_restart"
    assert (mine[-1].get("requested_by") or {}).get("target_pid") == me
    # The replacement's sentinel is left alone.
    assert json.loads(get_lifecycle_sentinel_path(home).read_text(encoding="utf-8-sig"))["pid"] == _REPLACEMENT_PID


def test_a_clean_stop_record_outlives_the_next_boot() -> None:
    home = _home()
    me = os.getpid()

    mark_exited(0, reason="graceful_shutdown")
    _replacement_claims_the_sentinel(home)  # the next boot rewrites the single-life sentinel

    mine = [r for r in _records(home) if r.get("pid") == me and r.get("exit_code") == 0]
    assert mine, "the exit was recorded only in the sentinel, which the next boot overwrote"
    assert mine[-1].get("exit_reason") == "graceful_shutdown"
