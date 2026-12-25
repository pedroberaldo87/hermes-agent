"""Catalog-cache identity parts for ``hermes_cli.models._credential_fingerprint``: external-process and plugin
providers, and the Hermes auth store."""

from __future__ import annotations

import hashlib
import json
import logging
import os
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

# What the credential pool rewrites in auth.json on ordinary requests: not part of a credential's identity.
_AUTH_BOOKKEEPING_KEYS = frozenset({
    "updated_at", "request_count", "last_status", "last_status_at", "last_error_code", "last_error_reason",
    "last_error_message", "last_error_reset_at", "status_cleared_at", "model_cooldowns", "model_cooldown_kinds",
    "failure_reason", "cooldown_kind", "transient_strikes", "transient_at",
})


def add_auth_store_identity(parts: list[str], path: Path, unreadable: Callable[[str, Path], None]) -> None:
    """Add auth.json to *parts* by identity: the pool stamps it every turn, which would expire every cached
    catalog and leave non-blocking pickers on the curated list. *unreadable* handles a file that is not JSON."""
    identity = _auth_store_identity(path)
    if identity is None:
        unreadable("auth.json", path)
    else:
        parts.append(f"auth.json@{identity}")


def _auth_store_identity(path: Path) -> str | None:
    """Digest of auth.json without the pool's bookkeeping; None when it cannot be read as JSON."""

    def _strip(node):
        if isinstance(node, dict):
            return {k: _strip(v) for k, v in node.items() if k not in _AUTH_BOOKKEEPING_KEYS}
        return [_strip(v) for v in node] if isinstance(node, list) else node

    try:
        stable = json.dumps(_strip(json.loads(path.read_text(encoding="utf-8-sig"))), sort_keys=True)
    except (OSError, ValueError):
        return None
    return hashlib.blake2b(stable.encode("utf-8", errors="replace"), digest_size=8).hexdigest()


def process_catalog_identity(provider: str) -> tuple[Any | None, list[str]]:
    """``(profile, parts)`` for an external-process provider, else ``(None, [])``.

    Such a provider discovers models through the launched program, so the command / argv env
    overrides and the resolved binary identify the catalog the way an API key identifies an HTTP one.
    """
    from providers import get_provider_profile

    profile = get_provider_profile(provider)
    if profile is None or profile.auth_type != "external_process":
        return None, []
    parts = [f"{ev}={os.environ.get(ev, '')}"
             for ev in (*profile.process_command_env_vars, profile.process_args_env_var) if ev]
    from hermes_cli.auth_external_process import external_process_command_and_path
    _, binary = external_process_command_and_path(profile)
    parts.append(f"binary={os.path.realpath(binary) if binary else ''}")
    return profile, parts


def plugin_settings_identity(provider: str) -> list[str]:
    """A digest of the saved settings of the ``$HERMES_HOME`` plugin serving *provider*, else ``[]``.

    A provider plugin may build its model list from its settings. Setting values can be secrets, so only the
    digest is returned, and a failed read logs its type alone (a YAML error quotes the file).
    """
    try:
        settings = [found for key in _settings_keys(provider) if (found := _saved_settings(key))]
        if not settings:
            return []
        canonical = _canonical(settings)
    except Exception as exc:  # health: allow BLE001 -- an unreadable setting only costs a refetch
        logger.debug("Plugin settings of provider %s are unreadable: %s", provider, type(exc).__name__)
        return ["plugin_settings=unreadable"]
    # blake2b for the CodeQL reason given in ``_credential_fingerprint``.
    return [f"plugin_settings={hashlib.blake2b(canonical.encode(), digest_size=16).hexdigest()}"]


def _settings_keys(provider: str) -> list[str]:
    """The ``plugins.entries`` keys holding settings for *provider*'s plugin; empty for a built-in provider."""
    import providers

    layer = providers._home_layer()
    home_key = providers._bound_home_layer()[2]
    canonical = layer.aliases.get(provider) or providers._ALIASES.get(provider, provider)
    module = layer.owner.get(canonical, "")
    package = layer.packages.get(module)
    if package is None:
        return []
    parent = package.parent
    scoped = f"{parent.name}/{package.name}"
    if module == providers._user_module_name(scoped, home_key):  # shipped inside a plugin: both have settings
        return [scoped, providers._manifest_field(parent, "name") or parent.name]
    own = providers._manifest_field(package, "name") or package.name
    # Under ``model-providers/`` the plugin manager's key is the path, the provider SDK's the manifest name.
    return [own, scoped] if parent.name == "model-providers" else [own]


def _saved_settings(key: str) -> dict[str, Any]:
    """Every config mapping ``PluginContext.get_config`` reads for plugin *key*, by where it was found."""
    from hermes_cli.config import load_config_readonly
    from hermes_cli.config_defaults import DEFAULT_CONFIG
    from hermes_cli.plugins_state import _nested_plugin_value, _plugin_settings_entry

    config = load_config_readonly()
    entry = _plugin_settings_entry(config, key) or {}
    found = {"settings": entry.get("settings"), "config": entry.get("config")}
    if key not in DEFAULT_CONFIG["plugins"] and key not in {"entries", "enabled", "disabled"}:
        found["legacy"] = _nested_plugin_value(config, ("plugins", key), None)
    return {f"{key}:{place}": value for place, value in found.items() if value and isinstance(value, Mapping)}


def _canonical(value: Any) -> str:
    """*value* as text that is equal only for equal settings, whatever order mappings and sets iterate in.

    YAML mapping keys keep their type (``1`` and ``"1"`` are two settings), which a JSON object would lose.
    """
    if isinstance(value, Mapping):
        return "{" + ",".join(sorted(f"{_canonical(key)}:{_canonical(item)}" for key, item in value.items())) + "}"
    if isinstance(value, (set, frozenset)):
        return "<" + ",".join(sorted(map(_canonical, value))) + ">"
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(map(_canonical, value)) + "]"
    return json.dumps(value, default=repr)


def drop_outdated_catalog_memo(provider: str, entry: Any, fingerprint: str) -> None:
    """Clear *provider*'s own in-process model memo when its cached row *entry* has another fingerprint.

    Without this the refetch gets the memoized old list back and saves it as current. Other providers
    keep their memos, and so does this one when only the row's age expired.
    """
    if not isinstance(entry, dict) or entry.get("fp") == fingerprint:
        return
    from providers import get_provider_profile

    invalidate = getattr(get_provider_profile(provider), "invalidate_catalog_cache", None)
    if invalidate is None:
        return
    try:
        invalidate()
    except Exception as exc:  # health: allow BLE001 -- a plugin's failing hook must not stop the refetch
        logger.debug("Provider %s could not clear its model memo: %s", provider, type(exc).__name__)
