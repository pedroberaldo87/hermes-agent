"""What the relay contributes to cron delivery: whether the generic ``relay`` identity is a delivery
target, and which logical platforms a connected relay fronts.

Split out of ``cron.scheduler_delivery``.
"""

from __future__ import annotations

import logging

# Log-record parity with the origin module.
logger = logging.getLogger("cron.scheduler")


def _relay_delivery_enabled() -> bool:
    try:
        from gateway.relay import relay_explicitly_disabled
        return not relay_explicitly_disabled()
    except Exception:
        logger.debug("relay enablement lookup failed", exc_info=True)
        return False


def _relay_fronted_delivery_platforms(connected: set) -> set:
    """Logical platforms deliverable through a connected relay. ``get_connected_platforms()`` only
    sees native platforms; fronted ones come from the same ``GATEWAY_RELAY_PLATFORMS`` stamp
    fire-time routing uses (validation symmetric with routing). No relay -> empty set."""
    if "relay" not in connected:
        return set()
    try:
        from gateway.relay import relay_fronted_platforms
        return relay_fronted_platforms()
    except Exception:
        logger.debug("relay fronted-platform lookup failed", exc_info=True)
        return set()
