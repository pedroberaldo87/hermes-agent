"""Anthropic model discovery recovers from an expired OAuth token the read-only resolver handed it (#156462)."""
import io
import urllib.error

from agent import anthropic_credentials
from hermes_cli import models

_EXPIRED, _FRESH = "sk-ant-oat01-expired", "sk-ant-oat01-fresh"


def test_discovery_refreshes_the_bearer_that_was_rejected_and_retries(monkeypatch):
    refreshed_for = []

    def get_json(url, *, timeout, headers):
        if headers["Authorization"] != f"Bearer {_FRESH}":
            raise urllib.error.HTTPError(url, 401, "expired", None, io.BytesIO(b"{}"))
        return {"data": [{"id": "claude-fixture-new"}], "has_more": False}

    def refresh(failed_key):
        refreshed_for.append(failed_key)
        return _FRESH

    monkeypatch.setattr(models, "_get_json", get_json)
    monkeypatch.setattr(anthropic_credentials, "refresh_anthropic_token_for_failed_key", refresh)

    assert models._fetch_anthropic_models(api_key=_EXPIRED) == ["claude-fixture-new"]
    assert refreshed_for == [_EXPIRED]
