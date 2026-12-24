"""An API turn that names another provider still runs while the primary is rate-limited (#165326).

Drives ``TurnRunner.run_sync`` with the real resolution chain and the real API server route
selection; only the credential resolver and the config reads are stubbed.
"""
from unittest.mock import patch

import pytest

from gateway.config import PlatformConfig
from gateway.platforms.api_server import APIServerAdapter
from gateway.run_turn_runner import TurnRunner
from gateway.session_api_turn import api_execution
from hermes_cli.auth import CODEX_RATE_LIMITED_CODE, AuthError
from tests.gateway.test_pre_agent_fallback_notice import _runner_with_real_runtime_resolution
from tests.gateway.test_pre_agent_primary_auth_failure import _AgentWithRoute, _ctx

_OTHER = {"provider": "custom", "api_key": "other-key", "base_url": "https://other.test/v1"}


def _only_the_other_provider_resolves(**kwargs):
    if kwargs.get("requested") == "custom:other":
        return dict(_OTHER)
    raise AuthError("Codex provider quota exhausted (429)", provider="openai-codex", code=CODEX_RATE_LIMITED_CODE)


def _run_api_turn(settings):
    ctx = _ctx(_AgentWithRoute)
    token = api_execution.set({"adapter": APIServerAdapter(PlatformConfig(enabled=True)), "settings": settings,
                               "history": None, "content": "hi", "relay_metadata": None})
    try:
        with patch("hermes_cli.runtime_provider.resolve_runtime_provider",
                   side_effect=_only_the_other_provider_resolves), \
             patch("hermes_cli.runtime_provider._get_model_config",
                   return_value={"provider": "openai-codex", "default": "profile-model"}), \
             patch("gateway.run._load_gateway_config", return_value={}), \
             patch("gateway.run._resolve_gateway_model", return_value="profile-model"), \
             patch("gateway.run._get_channel_override", return_value=None):
            result = TurnRunner(_runner_with_real_runtime_resolution(), ctx).run_sync()
    finally:
        api_execution.reset(token)
    return result, ctx.agent_holder[0]


@pytest.mark.parametrize("settings, model", [
    ({"requested_provider": "custom:other", "requested_model": "other-model"}, "other-model"),
    ({"requested_provider": "custom:other"}, "profile-model"),
    ({"requested_model": "alias", "route": {"provider": "custom:other", "model": "other-model"}}, "other-model"),
])
def test_a_rate_limited_primary_yields_to_a_provider_the_caller_named(settings, model):
    result, agent = _run_api_turn(settings)

    assert result["final_response"] == "ok"
    assert (agent.model, agent.provider, agent.base_url) == (model, "custom", _OTHER["base_url"])


@pytest.mark.parametrize("settings", [
    {},
    {"requested_provider": "openai-codex"},
    {"route": {"provider": "openai-codex"}},
])
def test_a_turn_without_another_provider_still_fails_as_rate_limited(settings):
    result, agent = _run_api_turn(settings)

    assert agent is None
    assert (result["failed"], result["failure_reason"], result["api_calls"]) == (True, "rate_limit", 0)
