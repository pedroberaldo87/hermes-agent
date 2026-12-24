"""auxiliary.vision.api_key reaches an explicitly configured OpenRouter or Anthropic vision client."""

from unittest.mock import MagicMock

import pytest

from agent.auxiliary_client import resolve_vision_provider_client


def _record_key(monkeypatch, provider, configured):
    """Stand in for *provider*'s client builder, with ``auxiliary.vision`` naming *configured*."""
    seen = {}

    def fake_backend(explicit_api_key=None, **_):
        seen["key"] = explicit_api_key
        return MagicMock(name=f"{provider}_client"), "some-vision-model"

    monkeypatch.setattr(f"agent.auxiliary_client._try_{provider}", fake_backend)
    monkeypatch.setattr("agent.auxiliary_client._get_auxiliary_task_config",
                        lambda task: {"provider": configured, "api_key": "FAKE-VISION-KEY"})
    return seen


@pytest.mark.parametrize("provider", ["openrouter", "anthropic"])
def test_explicit_vision_provider_uses_the_configured_key(monkeypatch, provider):
    seen = _record_key(monkeypatch, provider, provider)

    resolve_vision_provider_client()

    assert seen["key"] == "FAKE-VISION-KEY"


@pytest.mark.parametrize("provider,configured", [("openrouter", "anthropic"), ("anthropic", "openrouter")])
def test_retry_on_another_provider_does_not_carry_the_configured_key(monkeypatch, provider, configured):
    seen = _record_key(monkeypatch, provider, configured)

    # The shape of a same-provider retry after the fallback to auto: new provider name, configured key.
    resolve_vision_provider_client(provider=provider, api_key="FAKE-VISION-KEY")

    assert seen["key"] is None
