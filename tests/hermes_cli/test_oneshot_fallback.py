"""#81209: ``hermes -z`` must consult the fallback chain at *resolution* time.

A quota-exhausted / expired primary raises ``AuthError`` from ``resolve_runtime_provider`` before
``AIAgent`` exists, so the mid-session ``fallback_model`` wiring never gets a chance. The shared
``resolve_runtime_with_fallback`` helper gives oneshot the gateway's resolution-time behaviour."""

import time

import pytest

from hermes_cli.auth import AuthError, write_credential_pool
from hermes_cli.auth_constants import MODEL_RATE_LIMITED_CODE
from hermes_cli.runtime_provider import resolve_runtime_with_fallback

_CFG = {"fallback_providers": [
    {"provider": "anthropic", "model": "claude-x", "api_key": "fb-key"},
    {"provider": "openai", "model": "gpt-x"},
]}


class TestResolveRuntimeWithFallback:
    def test_auth_error_walks_chain_in_order_and_re_raises_primary(self, monkeypatch):
        calls = []

        def fake_resolve(**kw):
            calls.append(kw)
            if kw.get("requested") == "openai-codex":
                raise AuthError("Codex provider quota exhausted (429); retry after 39750s.")
            if kw.get("requested") == "anthropic":
                raise AuthError("anthropic key missing")
            return {"provider": kw["requested"], "api_key": "backup-key"}

        monkeypatch.setattr("hermes_cli.runtime_provider.resolve_runtime_provider", fake_resolve)
        runtime, entry = resolve_runtime_with_fallback(_CFG, requested="openai-codex", target_model="gpt-5.4")
        assert (runtime["provider"], entry["model"]) == ("openai", "gpt-x")
        # Chain walked in config order; the first entry got its inline api_key and its own model.
        assert [c.get("requested") for c in calls] == ["openai-codex", "anthropic", "openai"]
        assert calls[1]["explicit_api_key"] == "fb-key" and calls[1]["target_model"] == "claude-x"

        def all_fail(**kw):
            raise AuthError("primary down" if kw.get("requested") == "openai-codex" else "fallback down")

        monkeypatch.setattr("hermes_cli.runtime_provider.resolve_runtime_provider", all_fail)
        with pytest.raises(AuthError, match="primary down"):  # primary-error precedence
            resolve_runtime_with_fallback(_CFG, requested="openai-codex")

    def test_rate_limited_primary_skips_a_backup_whose_whole_pool_is_cooling(self, monkeypatch):
        """#171746: the Codex resolver still returns its stored token while every pool row is benched."""
        write_credential_pool("openai-codex", [{
            "id": "benched", "label": "benched", "source": "manual", "auth_type": "api_key",
            "access_token": "benched-key", "last_status": "exhausted", "last_status_at": time.time(),
            "last_error_code": 429, "last_error_reset_at": time.time() + 3600,
        }])
        quota = AuthError("primary cooling", code=MODEL_RATE_LIMITED_CODE)

        def resolve(**kw):
            if kw.get("requested") == "anthropic":
                raise quota
            return {"provider": kw["requested"], "api_key": "stored-login-token"}

        monkeypatch.setattr("hermes_cli.runtime_provider.resolve_runtime_provider", resolve)
        codex = {"provider": "openai-codex", "model": "gpt-x"}
        with pytest.raises(AuthError) as raised:
            resolve_runtime_with_fallback({"fallback_providers": [codex]}, requested="anthropic")
        assert raised.value is quota
        _, entry = resolve_runtime_with_fallback(
            {"fallback_providers": [codex, {"provider": "openai", "model": "gpt-y"}]}, requested="anthropic")
        assert entry["provider"] == "openai"
        # The entry's own key is not the pool's, so the pool's cooldown says nothing about it.
        _, entry = resolve_runtime_with_fallback(
            {"fallback_providers": [{**codex, "api_key": "own-key"}]}, requested="anthropic")
        assert entry["provider"] == "openai-codex"

    def test_misconfiguration_is_never_rerouted(self, monkeypatch, caplog):
        def typo(**kw):
            raise ValueError("Unknown provider 'antropic'")

        monkeypatch.setattr("hermes_cli.runtime_provider.resolve_runtime_provider", typo)
        with pytest.raises(ValueError):
            resolve_runtime_with_fallback(_CFG, requested="antropic")
        monkeypatch.setattr("hermes_cli.runtime_provider.resolve_runtime_provider", lambda **kw: {"provider": "p"})
        assert resolve_runtime_with_fallback({}) == ({"provider": "p"}, None)

        # A misconfigured *fallback* entry is skipped, but loudly: a typo must not vanish at debug level.
        def primary_down_first_entry_typo(**kw):
            if kw.get("requested") == "openai-codex":
                raise AuthError("primary down")
            if kw.get("requested") == "anthropic":
                raise ValueError("Unknown provider")
            return {"provider": kw["requested"], "api_key": "backup-key"}

        monkeypatch.setattr("hermes_cli.runtime_provider.resolve_runtime_provider", primary_down_first_entry_typo)
        with caplog.at_level("WARNING", logger="hermes_cli.runtime_provider"):
            _, entry = resolve_runtime_with_fallback(_CFG, requested="openai-codex")
        assert entry["provider"] == "openai"
        assert any(r.levelname == "WARNING" and "anthropic" in r.getMessage() for r in caplog.records)
