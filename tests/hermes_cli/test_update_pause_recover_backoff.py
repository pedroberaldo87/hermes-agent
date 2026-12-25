"""A launch's paused-gateway recovery never makes every command wait on the same unready relaunch.

``recover()`` runs before every command (chat, doctor, a Desktop-spawned serve). The Windows resume
it calls waits out a readiness budget per relaunched gateway; that resume cannot run off Windows, so
a stand-in reports what it was handed and fails the way an unready relaunch does. The record, the
claim, the hand-back and the backoff are the real ones, on real files.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from hermes_cli import update_pause_record as pause_record

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="the stand-in replaces the native resume")


def _claims() -> list:
    return pause_record._claims(pause_record.record_path())


def test_an_unready_relaunch_stalls_one_launch_per_backoff_window_and_stays_owed(tmp_path, monkeypatch, capsys):
    import hermes_cli.update_cmd_windows as w
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    pause_record.write(pause_record.stamp_tree({"resume_needed": True, "profiles": {"alpha": 4194000}}),
                       owner=pause_record.UNOWNED)  # a killed update's set; pid 4194000 is long gone
    handed = []

    def resume(token):
        handed.append(sorted(token.get("profiles") or {}))
        print("relaunched; waiting for readiness")
        raise RuntimeError("Windows gateway relaunch after update was not verified alive: alpha")

    monkeypatch.setattr(w, "_resume_windows_gateways_after_update", resume)
    pause_record.recover(["status"])
    pause_record.recover(["chat"])
    assert handed == [["alpha"]], "a launch inside the backoff waited on the unready relaunch again"
    [claim] = _claims()
    token = pause_record.read(claim)["token"]
    assert token["profiles"] == {"alpha": 4194000}, "the unready gateway's restart debt was dropped"
    assert token["relaunch_retry"]["profile:alpha"]["attempts"] == 1
    out = capsys.readouterr()
    assert "waiting for readiness" not in out.out and "waiting for readiness" in out.err, \
        "recovery wrote into the stdout of an unrelated command"

    body = json.loads(claim.read_text(encoding="utf-8"))
    body["token"]["relaunch_retry"]["profile:alpha"]["next_at"] = 0  # the window elapsed
    claim.write_text(json.dumps(body), encoding="utf-8")
    pause_record.recover(["status"])
    assert handed == [["alpha"], ["alpha"]], "the debt was not retried once its backoff elapsed"
    [claim] = _claims()
    assert pause_record.read(claim)["token"]["relaunch_retry"]["profile:alpha"]["attempts"] == 2


_LIVE_GATEWAY = """
import time
from gateway.status import acquire_gateway_runtime_lock, write_pid_file
assert acquire_gateway_runtime_lock()
write_pid_file()
print("ready", flush=True)
time.sleep(120)
"""


@pytest.mark.spawns_gateway_lookalike  # its own stub, which reads as a gateway and is reaped here
def test_recovery_leaves_an_already_running_profile_gateway_alone(tmp_path, monkeypatch):
    """Regression for #175686: a relaunch runs ``gateway run --replace``, ending the running one."""
    import hermes_cli.update_cmd_windows as w
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    home = tmp_path / "profiles" / "alpha"
    home.mkdir(parents=True)
    script = tmp_path / "gateway" / "run.py"  # a command line the liveness probe reads as a gateway
    script.parent.mkdir()
    script.write_text(_LIVE_GATEWAY, encoding="utf-8")
    pause_record.write(pause_record.stamp_tree(
        {"resume_needed": True, "profiles": {"alpha": 4194000, "beta": 4194001}}), owner=pause_record.UNOWNED)
    handed = []

    def resume(token):
        handed.append(sorted(token["profiles"]))
        token.update(profiles={}, resume_needed=False)

    monkeypatch.setattr(w, "_resume_windows_gateways_after_update", resume)
    env = {**os.environ, "HERMES_HOME": str(home), "PYTHONPATH": str(Path(__file__).resolve().parents[2])}
    with subprocess.Popen([sys.executable, str(script), "--profile", "alpha"],
                          stdout=subprocess.PIPE, text=True, env=env) as live:
        try:
            assert live.stdout.readline().strip() == "ready"
            pause_record.recover(["gateway", "status"])
        finally:
            live.kill()
    assert handed == [["beta"]], "recovery relaunched over a running gateway"
    assert not pause_record.orphans() and not _claims(), "the served profile is still owed a restart"
