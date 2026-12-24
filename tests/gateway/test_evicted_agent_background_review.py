"""A turn that evicts the cached agent cancels that agent's background review first."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock

from agent import background_review
from gateway.session_execution import GatewaySessionAgentMixin


def test_evicted_agent_review_is_cancelled_before_its_clients_are_released(monkeypatch):
    calls = []
    evicted, fresh = SimpleNamespace(name="old"), SimpleNamespace(name="new")
    monkeypatch.setattr(
        background_review, "cancel_background_review_for_live_turn", lambda agent: calls.append(("cancel", agent)))
    monkeypatch.setattr("gateway.session_execution.turn_device", lambda _turn: None)
    monkeypatch.setattr("gateway.session_execution.turn_abandoned", lambda _ctx: False)

    turn = GatewaySessionAgentMixin()
    turn._ctx = MagicMock()
    turn._runner = MagicMock()
    turn._runner._extract_cache_busting_config.return_value = {}
    turn._runner._agent_cache_lock = None
    turn._skip_context_files = lambda _platform: False
    turn._cached_sid_is_dead = lambda *_: (None, False)
    turn._current_message_count = lambda: 0
    turn._lookup_cached_agent = lambda *_: GatewaySessionAgentMixin._CachedAgentLookup(evicted=evicted)
    turn._release_evicted_agent = lambda agent: calls.append(("release", agent))
    turn._build_fresh_agent = lambda *_: fresh

    agent, reused = turn._resolve_turn_agent({"model": "m", "runtime": {}}, "cli", "", 1, None, None)

    assert (agent, reused) == (fresh, False)
    assert calls == [("cancel", evicted), ("release", evicted)]
