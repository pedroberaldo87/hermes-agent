"""An alias spelling of ``model.provider`` keeps the saved ``model.base_url``."""

import pytest

from hermes_cli import runtime_provider as rp


@pytest.mark.parametrize("spelling", ["lm-studio", "lm_studio"])
def test_alias_spelling_keeps_the_saved_base_url(spelling):
    model_cfg = {"provider": spelling, "base_url": "http://192.168.1.10:1234/v1"}
    assert rp._config_base_url_for_provider(model_cfg, "lmstudio") == "http://192.168.1.10:1234/v1"
    assert rp._config_base_url_for_provider(model_cfg, "openrouter") == ""
