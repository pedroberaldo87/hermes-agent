"""External memory takes only words a person wrote.

Two leaks fed scripts and file contents to the user's memory as if the user had typed them:

- a run nobody types (``hermes chat -q``/``-z`` from a script or harness, ``-c -q``, a Kanban worker, a webhook) ran
  with ``agent_context="primary"``: every worker prompt and pasted document was synced as the user's words. The
  run is now labelled ``"automation"`` and the manager keeps its transcript off the provider, while recall stays on.
  A one-shot session a person reopens with ``hermes -c`` is typed again and syncs;
- an ``@file`` reference expands into an ``--- Attached Context ---`` block appended to the stored user row, so the
  whole file was synced as the user's message. Memory keeps the typed text only.
"""

from types import SimpleNamespace

import pytest

from agent.agent_init_memory_provider import _memory_provider_init_kwargs
from agent.memory_manager import MemoryManager
from agent.memory_provider import MemoryProvider
from agent.memory_turn_sync import _clean


class _RecordingProvider(MemoryProvider):
    def __init__(self):
        self.calls = []

    @property
    def name(self):
        return "recording"

    def is_available(self):
        return True

    def initialize(self, session_id, **kwargs):
        return None

    def get_tool_schemas(self):
        return []

    def prefetch(self, query, *, session_id=""):
        self.calls.append("prefetch")
        return "recall"

    def sync_turn(self, user_content, assistant_content, *, session_id="", **kwargs):
        self.calls.append("sync_turn")

    def on_session_end(self, messages):
        self.calls.append("on_session_end")

    def on_delegation(self, task, result, *, child_session_id="", **kwargs):
        self.calls.append("on_delegation")


def _manager(agent_context):
    provider = _RecordingProvider()
    mgr = MemoryManager()
    mgr.add_provider(provider)
    mgr.initialize_all("sess-auto", agent_context=agent_context)
    return mgr, provider


def test_automation_session_writes_nothing_but_still_recalls():
    mgr, provider = _manager("automation")
    mgr.capture_user_words("worker prompt", session_id="sess-auto", token="t")
    assert mgr.take_user_words("sess-auto") == []
    mgr.sync_all("worker prompt", "worker answer", session_id="sess-auto")
    mgr.flush_pending(timeout=5)
    mgr.on_session_end([{"role": "user", "content": "worker prompt"}])
    mgr.on_delegation("task", "result", child_session_id="child")
    assert mgr.prefetch_all("worker prompt") == "recall"
    assert provider.calls == ["prefetch"]


def test_primary_session_still_writes():
    mgr, provider = _manager("primary")
    mgr.sync_all("user text", "assistant text", session_id="sess-auto")
    mgr.flush_pending(timeout=5)
    assert "sync_turn" in provider.calls


class _Agent(SimpleNamespace):
    """An agent whose optional identity attributes (gateway user/chat ids, parent, db) are all unset."""

    def __getattr__(self, name):
        return None


def _agent(platform="cli"):
    return _Agent(session_id="s1", platform=platform)


@pytest.fixture(autouse=True)
def _no_single_query_marker(monkeypatch):
    monkeypatch.delenv("HERMES_SINGLE_QUERY_SESSION", raising=False)
    monkeypatch.delenv("HERMES_SESSION_SOURCE", raising=False)


def _context_under(tmp_path, source, *, finite=None):
    from dataclasses import replace

    from gateway.session_finite import finite_turn_scope
    from gateway.session_policy import build_policy, policy_scope

    policy = replace(build_policy({"source": "cli" if source == "kanban" else source, "cwd": str(tmp_path),
                                   "model": "m"}, {}), source=source)
    with policy_scope(policy):
        if finite is None:
            return _memory_provider_init_kwargs(_agent(), "cli")["agent_context"]
        with finite_turn_scope(finite):
            return _memory_provider_init_kwargs(_agent(), "cli")["agent_context"]


@pytest.mark.parametrize("source, expected", [
    ("oneshot", "automation"), ("kanban", "automation"), ("tool", "automation"),
    ("gui", "primary"), ("cli", "primary"), ("tui", "primary"),
])
def test_session_source_decides_the_memory_context(tmp_path, source, expected):
    assert _context_under(tmp_path, source) == expected


def test_the_label_does_not_copy_the_turn_it_was_built_in(tmp_path):
    """The gateway reuses one agent per session: an agent first built for ``-c -q`` stays ``primary``."""
    assert _context_under(tmp_path, "cli", finite=True) == "primary"


def _synced_per_turn(tmp_path, *, source, agent_context, turns):
    from dataclasses import replace

    from gateway.session_finite import finite_turn_scope
    from gateway.session_policy import build_policy, policy_scope

    policy = replace(build_policy({"source": "cli" if source == "kanban" else source, "cwd": str(tmp_path),
                                   "model": "m"}, {}), source=source)
    provider = _RecordingProvider()
    with policy_scope(policy):
        mgr = MemoryManager()
        mgr.add_provider(provider)
        mgr.initialize_all("sess-1", agent_context=agent_context, platform="cli")
        seen = []
        for finite in turns:
            before = provider.calls.count("sync_turn")
            with finite_turn_scope(finite):
                mgr.sync_all("user text", "assistant text", session_id="sess-1")
            mgr.flush_pending(timeout=5)
            seen.append(provider.calls.count("sync_turn") > before)
    return seen


def test_the_turn_decides_on_a_shared_agent(tmp_path):
    assert _synced_per_turn(tmp_path, source="cli", agent_context="primary", turns=(True, False)) == [False, True]
    assert _synced_per_turn(tmp_path, source="oneshot", agent_context="automation", turns=(True, False)) == [False, True]
    assert _synced_per_turn(tmp_path, source="kanban", agent_context="automation", turns=(False,)) == [False]


@pytest.mark.parametrize("platform, expected", [("webhook", "automation"), ("telegram", "primary"), ("cron", "cron")])
def test_messaging_and_delivery_platforms_without_a_policy(monkeypatch, platform, expected):
    from gateway import session_policy
    monkeypatch.setattr(session_policy, "active_policy", lambda: None)
    assert _memory_provider_init_kwargs(_agent(platform), platform)["agent_context"] == expected


def test_attached_context_is_not_the_users_words():
    from agent.context_references import strip_attached_context

    typed = "@file:/tmp/a.md\n\nLê isso e me diz o que acha"
    expanded = f"{typed}\n\n--- Context Warnings ---\n- big\n\n--- Attached Context ---\n\n# a.md\n" + "x" * 5000
    assert strip_attached_context(expanded) == typed
    assert _clean(expanded) == typed
    assert _clean(typed) == typed
