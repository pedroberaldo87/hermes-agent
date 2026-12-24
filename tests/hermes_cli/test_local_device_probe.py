"""The engine device probe runs from the engine folder, where ROCm's libraries find their data."""
from __future__ import annotations

from types import SimpleNamespace

from hermes_cli.local_runtime import devices


def test_probe_runs_with_the_engine_folder_as_working_directory(tmp_path, monkeypatch):
    seen = {}

    def run(argv, **kwargs):
        seen.update(kwargs)
        return SimpleNamespace(returncode=0, stdout="[]")

    monkeypatch.setattr(devices.subprocess, "run", run)

    assert devices.probe_devices(tmp_path, "hip") == []
    assert seen["cwd"] == str(tmp_path.resolve())
