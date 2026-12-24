"""`hermes secrets` runs outside the gateway, so a mapping change has to say how to apply it."""
from __future__ import annotations

import argparse

import pytest

from hermes_cli import onepassword_secrets_cli as op_cli
from hermes_cli._secrets_common import gateway_restart_note


def test_restart_note_pins_the_named_profile(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / ".hermes" / "profiles" / "work"))
    assert "hermes -p work gateway" in gateway_restart_note()


@pytest.mark.parametrize("command", [op_cli.cmd_set, op_cli.cmd_remove])
def test_mapping_changes_name_the_gateway_restart(command, monkeypatch, capsys):
    cfg = {"secrets": {"onepassword": {"enabled": True, "env": {"FOO": "op://Vault/Item/field"}}}}
    monkeypatch.setenv("COLUMNS", "200")
    monkeypatch.setattr(op_cli, "load_config", lambda: cfg)
    monkeypatch.setattr(op_cli, "save_config", lambda saved: None)

    assert command(argparse.Namespace(env_var="FOO", reference="op://Vault/Item/field")) == 0
    assert "hermes gateway restart" in capsys.readouterr().out
