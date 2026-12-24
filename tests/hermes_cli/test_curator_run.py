"""Tests for `hermes curator run` CLI behavior."""

from __future__ import annotations

from types import SimpleNamespace

def _args(**kwargs):
    values = {
        "dry_run": False,
        "synchronous": False,
        "background": False,
    }
    values.update(kwargs)
    return SimpleNamespace(**values)

def test_run_defaults_to_synchronous(monkeypatch, capsys):
    import agent.curator as curator_state
    import hermes_cli.curator as curator_cli

    calls = []
    monkeypatch.setattr(curator_state, "is_enabled", lambda: True)
    monkeypatch.setattr(
        curator_state,
        "run_curator_review",
        lambda **kwargs: calls.append(kwargs) or {"auto_transitions": {}},
    )

    assert curator_cli._cmd_run(_args()) == 0

    assert calls[0]["synchronous"] is True
    assert calls[0]["dry_run"] is False
    assert "background" not in capsys.readouterr().out


def test_dry_run_hint_does_not_promise_to_apply_the_report(monkeypatch, capsys):
    import agent.curator as curator
    import hermes_cli.curator as curator_cli

    monkeypatch.setattr(curator, "is_enabled", lambda: True)
    monkeypatch.setattr(curator, "get_consolidate", lambda: False)
    monkeypatch.setattr(curator, "run_curator_review", lambda **_: {})

    assert curator_cli._cmd_run(SimpleNamespace(dry_run=True, consolidate=True)) == 0

    out = capsys.readouterr().out
    assert "`hermes curator run --consolidate` starts a fresh pass" in out
    assert "to apply" not in out
