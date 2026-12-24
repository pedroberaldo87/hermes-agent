"""The generic ``relay`` identity is a cron delivery platform with a config.yaml home."""

from unittest.mock import MagicMock, patch

from cron.scheduler_delivery import _resolve_single_delivery_target
from gateway.config import HomeChannel, Platform


def _relay_home_config():
    home = HomeChannel(platform=Platform.RELAY, chat_id="relay-home", name="Home")
    config = MagicMock()
    config.platforms = {}
    config.get_home_channel = lambda p: home if p == Platform.RELAY else None
    return config


def test_bare_relay_resolves_to_its_home_channel():
    with patch("gateway.config.load_gateway_config", return_value=_relay_home_config()):
        target = _resolve_single_delivery_target({}, "relay")

    assert target is not None
    assert (target["platform"], target["chat_id"]) == ("relay", "relay-home")


def test_origin_without_origin_falls_back_to_relay_home():
    with patch("gateway.config.load_gateway_config", return_value=_relay_home_config()):
        target = _resolve_single_delivery_target({}, "origin")

    assert target is not None
    assert (target["platform"], target["chat_id"]) == ("relay", "relay-home")
