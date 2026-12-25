"""The resolved route of one auxiliary call (sibling of ``auxiliary_client``)."""

from __future__ import annotations

from typing import Any, NamedTuple, Optional


class _ResolvedAuxRoute(NamedTuple):
    client: Any
    final_model: Optional[str]
    resolved_provider: str
    effective_provider: str
    resolved_model: Optional[str]  # what same-provider retries ask for
