import pytest

from gateway.session_api_turn import api_execution, runtime_for_caller_route
from hermes_cli.auth import CODEX_RATE_LIMITED_CODE, AuthError


@pytest.mark.parametrize("settings, survives", [({"requested_provider": "custom:other"}, True), ({}, False)])
def test_a_rate_limited_primary_yields_to_a_provider_the_caller_named(settings, survives, monkeypatch):
    monkeypatch.setattr("gateway.run._resolve_gateway_model", lambda *a, **kw: "profile-model")
    error = RuntimeError("quota exhausted")
    error.__cause__ = AuthError("429", provider="openai-codex", code=CODEX_RATE_LIMITED_CODE)
    token = api_execution.set({"settings": settings})
    try:
        if survives:
            assert runtime_for_caller_route(error) == ("profile-model", {})
        else:
            with pytest.raises(RuntimeError, match="quota exhausted"):
                runtime_for_caller_route(error)
    finally:
        api_execution.reset(token)
