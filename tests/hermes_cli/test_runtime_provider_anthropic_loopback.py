"""``model.base_url`` pointing native Anthropic at a loopback proxy."""

import pytest

from hermes_cli import runtime_provider as rp


@pytest.mark.parametrize("base_url", ["http://127.0.0.1:8080", "http://localhost:8080/v1"])
def test_anthropic_cfg_base_url_honors_declared_loopback_proxy_root(base_url):
    cfg = {"provider": "anthropic", "base_url": base_url, "api_mode": "anthropic_messages"}
    assert rp._anthropic_cfg_base_url(cfg) == base_url
    # Without the declared wire it may be a leftover local OpenAI-compatible server.
    assert rp._anthropic_cfg_base_url({"provider": "anthropic", "base_url": base_url}) == ""
