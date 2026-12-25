"""`hermes secrets` runs outside the gateway, so a mapping change has to say how to apply it."""
from __future__ import annotations

import argparse
from types import SimpleNamespace

import pytest

from hermes_cli import gateway
from hermes_cli import onepassword_secrets_cli as op_cli


@pytest.fixture
def mapping(monkeypatch):
    """Arguments for ``set``/``remove`` against an enabled, in-memory 1Password config."""
    cfg = {"secrets": {"onepassword": {"enabled": True, "env": {"FOO": "op://Vault/Item/field"}}}}
    monkeypatch.setenv("COLUMNS", "200")
    monkeypatch.setattr(op_cli, "load_config", lambda: cfg)
    monkeypatch.setattr(op_cli, "save_config", lambda saved: None)
    return argparse.Namespace(env_var="FOO", reference="op://Vault/Item/field")


@pytest.mark.parametrize("command", [op_cli.cmd_set, op_cli.cmd_remove])
def test_mapping_changes_name_the_gateway_restart(command, mapping, capsys):
    assert command(mapping) == 0
    assert "hermes gateway restart" in capsys.readouterr().out


def test_restart_note_pins_the_named_profile(mapping, tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / ".hermes" / "profiles" / "work"))
    assert op_cli.cmd_remove(mapping) == 0
    assert "hermes -p work gateway restart" in capsys.readouterr().out


def test_restart_note_names_the_default_multiplexer_without_a_host_record(mapping, tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / ".hermes" / "profiles" / "work"))
    monkeypatch.setattr(gateway, "_served_by_another_host_gateway", lambda: None)
    monkeypatch.setattr(gateway, "named_profile_served_by_running_multiplexer", lambda: True)
    assert op_cli.cmd_remove(mapping) == 0
    assert "hermes -p default gateway restart" in capsys.readouterr().out


def test_restart_note_names_the_gateway_that_serves_the_profile(mapping, tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / ".hermes" / "profiles" / "work"))
    monkeypatch.setattr(gateway, "_served_by_another_host_gateway", lambda: SimpleNamespace(profile_label="default"))
    assert op_cli.cmd_remove(mapping) == 0
    assert "hermes -p default gateway restart" in capsys.readouterr().out
