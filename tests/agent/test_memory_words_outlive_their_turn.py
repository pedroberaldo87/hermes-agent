"""A message Hermes accepted reaches external memory even when its own turn never completes.

Entered only through what main already has: ``AIAgent.run_conversation`` (where a turn takes the user's
message) and ``AIAgent._sync_external_memory_for_turn`` (what the turn finalizer calls with the reply), on a
bare agent with a real ``MemoryManager`` and a recording provider. The conversation loop is out of scope:
every turn stops right after its entry, at the durable-lease admission, and the completion of the last one is
the finalizer's call with its reply.
"""
from __future__ import annotations

import uuid

import pytest

from agent.memory_manager import MemoryManager
from agent.memory_provider import MemoryProvider


class _LeaseUnavailable(OSError):
    """The session store refusing the turn's durable lease: the turn ends right after it took the message."""


class _RecordingProvider(MemoryProvider):
    def __init__(self) -> None:
        self.synced: list[str] = []

    @property
    def name(self) -> str:
        return "recording"

    def initialize(self, session_id: str = "", **kwargs) -> None:
        pass

    def is_available(self) -> bool:
        return True

    def get_tool_schemas(self):
        return []

    def queue_prefetch(self, query, *, session_id: str = "") -> None:
        pass

    def sync_turn(self, user_content, assistant_content, *, session_id="", messages=None, turn_author=None):
        self.synced.append(user_content)

    def on_session_switch(self, new_session_id, parent_session_id="", reset=False, **kwargs):
        pass


@pytest.fixture
def agent_and_provider(monkeypatch):
    from agent import background_review, turn_facade_lease
    from run_agent import AIAgent

    def _refuse(*_args, **_kwargs):
        raise _LeaseUnavailable("session store unavailable")

    monkeypatch.setattr(background_review, "cancel_background_review_for_live_turn", lambda _agent: None)
    monkeypatch.setattr(turn_facade_lease, "admit_durable_turn_lease", _refuse)
    manager = MemoryManager()
    provider = _RecordingProvider()
    manager.add_provider(provider)
    agent = AIAgent.__new__(AIAgent)
    agent._memory_manager = manager
    agent.session_id = f"words-{uuid.uuid4().hex}"
    agent._turn_author = None
    yield agent, provider
    manager.shutdown_all()


def _take(agent, text):
    """``run_conversation`` takes *text* as the turn's message; the turn stops right after its entry."""
    with pytest.raises(_LeaseUnavailable):
        agent.run_conversation(text)


def test_the_words_of_a_turn_that_never_completed_ride_the_next_reply(agent_and_provider):
    agent, provider = agent_and_provider

    _take(agent, "archive the logs")  # this turn never completes
    _take(agent, "done?")
    agent._sync_external_memory_for_turn(original_user_message="done?", final_response="Archived.",
                                         interrupted=False)  # the next turn completes with a reply

    assert agent._memory_manager.flush_pending(timeout=10)
    assert provider.synced == ["archive the logs\n\ndone?"]
