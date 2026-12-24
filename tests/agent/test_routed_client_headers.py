"""Client headers for a ``providers:`` entry named after a built-in provider."""

from openai import OpenAI

import agent.auxiliary_client as aux
from agent.agent_init import _client_kwargs_from_routed


def test_routed_client_without_custom_headers_does_not_pin_the_sdk_identity():
    client = OpenAI(api_key="test-key", base_url="http://127.0.0.1:9/v1")

    assert "default_headers" not in _client_kwargs_from_routed(client, None)


def test_named_entry_keeps_the_builtin_profile_headers(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / "config.yaml").write_text(
        "providers:\n  opencode-go:\n    api_key: test-key\n    base_url: http://127.0.0.1:9/v1\n"
    )

    client, _ = aux.resolve_provider_client("opencode-go", model="deepseek-v4.1-flash", raw_codex=True)

    assert client._custom_headers["User-Agent"].startswith("HermesAgent/")
    assert client._custom_headers["X-Title"] == "Hermes Agent"
