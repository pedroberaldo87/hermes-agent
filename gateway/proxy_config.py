"""The ``gateway.proxy_url`` setting that turns proxy mode on."""
from __future__ import annotations


def configured_proxy_url() -> str:
    """``gateway.proxy_url`` from config.yaml, stripped; ``""`` when unset or ``gateway:`` holds no settings."""
    from gateway.run import _load_gateway_config

    section = _load_gateway_config().get("gateway")
    return ((section.get("proxy_url") if isinstance(section, dict) else None) or "").strip()
