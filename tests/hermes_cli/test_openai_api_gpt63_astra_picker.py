"""gpt-6.3-astra reaches the OpenAI API picker when the key's live /v1/models lists it."""
from __future__ import annotations

from hermes_cli import models


def test_openai_api_catalog_advertises_an_account_listed_gpt63_astra(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    monkeypatch.setattr(models, "fetch_api_models",
                        lambda *a, **k: ["gpt-6.3-astra", "gpt-6.3-astra-healthcare"])
    monkeypatch.setattr(models, "_openai_discovery_base_url", lambda _p: "https://api.openai.com/v1")

    listed = models._openai_catalog("openai-api", True)

    assert "gpt-6.3-astra" in listed
    assert "gpt-6.3-astra-healthcare" not in listed
    assert models._model_requires_account_discovery("openai-api", "gpt-6.3-astra")
