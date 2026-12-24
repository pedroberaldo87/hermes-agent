"""A served profile's plugin secret sources must be registered before the gateway hydrates it (#149014)."""
from __future__ import annotations

from tests.cron import test_external_worker_secret_sources as worker_sources

homes = worker_sources.homes  # the fixture: a bare launch home, a profile shipping the vault plugin


def test_profile_secret_scope_includes_its_plugin_source(homes, monkeypatch):
    from gateway.run import _load_profile_secret_scope

    monkeypatch.setattr("agent.secret_scope._MULTIPLEX_ACTIVE", True)  # a multiplexed gateway
    _launch, profile = homes
    assert _load_profile_secret_scope(profile).get("TESTVAULT_API_KEY") == "stub-vault-key"


def test_built_in_sources_alone_scan_no_plugin_before_hydrating(homes, monkeypatch):
    """A plugin's ``register()`` keeps seeing what the built-in sources supply: it runs after them."""
    from gateway.run_profile_secrets import hydrate_profile_secrets

    monkeypatch.setattr("agent.secret_scope._MULTIPLEX_ACTIVE", True)
    _launch, profile = homes
    (profile / "config.yaml").write_text("secrets:\n  bitwarden:\n    enabled: false\n", encoding="utf-8")
    scans = []
    monkeypatch.setattr("hermes_cli.plugins.discover_plugins", lambda **kwargs: scans.append(kwargs))

    hydrate_profile_secrets(profile)

    assert scans == []
