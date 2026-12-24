"""Rotate the published auxiliary main-runtime key after a credential refresh.

Split from ``agent.auxiliary_client`` (facade size cap).
"""

from __future__ import annotations

from typing import Any


def rotate_runtime_main_api_key(old: Any, new: Any) -> None:
    """Swap a revoked main key for its replacement in the published runtime, IN PLACE.

    A refresh can run inside a request worker's copied Context, where rebinding the ContextVar
    would stay invisible to the turn thread; the published dict is shared, so mutating it is not.
    """
    from agent.auxiliary_client import _RUNTIME_MAIN_CONTEXT, _normalize_api_key

    runtime = _RUNTIME_MAIN_CONTEXT.get()
    if isinstance(runtime, dict) and runtime.get("api_key") == old:
        runtime["api_key"] = _normalize_api_key(new)


def follow_runtime_main_route(agent: Any, old_provider: str, old_model: str) -> None:
    """Move the published runtime to the agent's new route after a mid-turn fallback, IN PLACE.

    Tool gates (native vision) read this runtime while message assembly reads the agent; the two
    must name the same model. Only a runtime still on the route being left moves.
    """
    from agent.auxiliary_client import _RUNTIME_MAIN_CONTEXT, _normalize_api_key

    runtime = _RUNTIME_MAIN_CONTEXT.get()
    if not (isinstance(runtime, dict) and runtime.get("provider") == (old_provider or "").strip().lower()
            and runtime.get("model") == (old_model or "").strip()):
        return
    for field in ("provider", "requested_provider", "model", "base_url", "api_mode", "auth_mode"):
        value = str(getattr(agent, field, "") or "").strip()
        runtime[field] = value.lower() if field in ("provider", "requested_provider", "auth_mode") else value
    runtime["api_key"] = _normalize_api_key(getattr(agent, "api_key", ""))
