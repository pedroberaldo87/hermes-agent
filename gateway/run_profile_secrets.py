"""One served profile's secret hydration, its plugins first when a source it names needs them.

A plugin-registered secret source (``ctx.register_secret_source()``) exists only after that
profile's discovery, so hydrating first would skip it (the gateway sibling of #121929).
"""
from __future__ import annotations

import logging
from pathlib import Path

logger = logging.getLogger("gateway.run")


def hydrate_profile_secrets(profile_home: Path) -> None:
    """Hydrate *profile_home*'s external secret sources. Blocking: call it off the event loop.

    Discovery runs first only when the profile names a source that is not registered yet, so with
    built-in sources alone a plugin's ``register()`` still runs after hydration. And only under
    multiplex semantics: elsewhere (the dashboard reading a profile's key) its source re-apply
    would copy that profile's ``.env`` into ``os.environ``."""
    from agent.runtime_scope import bind_state, scope_for_profile
    from agent.secret_scope import is_multiplex_active
    from hermes_cli.env_loader import (
        hydrate_profile_secret_sources, secret_sources_ready, secret_sources_registered)

    if is_multiplex_active() and not secret_sources_ready(profile_home):
        try:
            if not secret_sources_registered(profile_home):
                with bind_state(scope_for_profile(profile_home), hydrate_secrets=False):
                    from hermes_cli.plugins import discover_plugins
                    discover_plugins()
        except Exception:
            logger.warning("Plugin discovery before secret hydration failed for %s", profile_home, exc_info=True)
    hydrate_profile_secret_sources(profile_home)
