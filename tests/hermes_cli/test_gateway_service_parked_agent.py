"""A LaunchAgent that launchd keeps registered without a process is not a running gateway service."""

from types import SimpleNamespace

import pytest

import hermes_cli.gateway as gateway_cli


@pytest.mark.platforms("macos")
def test_is_service_running_is_false_for_a_parked_launch_agent(monkeypatch):
    """``launchctl list`` exits 0 for a registered job that runs no process."""
    monkeypatch.setattr(gateway_cli, "get_launchd_plist_path", lambda: SimpleNamespace(exists=lambda: True))
    monkeypatch.setattr(gateway_cli, "get_launchd_label", lambda: "ai.hermes.gateway")
    monkeypatch.setattr(gateway_cli.subprocess, "run", lambda *a, **k: SimpleNamespace(
        returncode=0, stdout='{\n\t"Label" = "ai.hermes.gateway";\n\t"LastExitStatus" = 0;\n};\n', stderr=""))

    assert gateway_cli._is_service_running() is False
