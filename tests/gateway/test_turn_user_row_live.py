"""A turn's committed user row reaches every viewer of the session as ``message.user`` before the reply.

Desktop showed a second window the answer with no question above it, and a queued prompt that ran showed it
in neither: the authority published ``message.start``/``message.delta`` for the turn but never the user row the
agent had already committed. The agent now hands each freshly appended user row to
``user_row_committed_callback`` right after the commit (before the first model call), and the session
authority's turn wires that callback to publish the row's ``session.resume`` display projection on the claim's
own stream, so hidden, model-only and scaffold rows and every internal key of the stored dict stay home.
"""
from pathlib import Path
import tempfile
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from run_agent import AIAgent
from tests.fixtures.storage_read import transcript_rows
from tests.fixtures.storage_seed import seed_session
from tests.gateway.fixtures.storage_handles import storage_handle


@pytest.fixture(autouse=True)
def _no_titles(monkeypatch):
    monkeypatch.setattr("agent.title_generator.maybe_auto_title", lambda *args, **kwargs: None)


def _agent(home: Path, session_id: str):
    (home / "logs").mkdir(parents=True, exist_ok=True)
    with (
        patch("tools.schemas.get_tool_definitions", return_value=[]),
        patch("tools.schemas.check_toolset_requirements", return_value={}),
        patch("agent.process_bootstrap.OpenAI"),
        patch("run_agent._hermes_home", home),
        patch("agent.model_metadata.fetch_model_metadata", return_value={}),
    ):
        agent = AIAgent(api_key="test-key", base_url="https://openrouter.ai/api/v1", quiet_mode=True,
                        skip_context_files=True, skip_memory=True)
    agent.client = MagicMock()
    agent._cached_system_prompt = "You are helpful."
    agent._use_prompt_caching = False
    agent.compression_enabled = False
    agent.save_trajectories = False
    db = storage_handle(home)
    seed_session(db, session_id, "tui", model="test/model")
    agent._session_db = agent.persistence = db
    agent._session_db_created = True
    agent.session_id = session_id
    agent._last_flushed_db_idx = 0
    agent._flushed_db_message_ids = set()
    agent._persist_disabled = False
    return agent, db


def _reply(text):
    msg = SimpleNamespace(content=text, tool_calls=None)
    return SimpleNamespace(choices=[SimpleNamespace(message=msg, finish_reason="stop")], model="test/model", usage=None)


def test_the_prompt_row_is_announced_once_committed_and_before_the_first_model_call():
    home = Path(tempfile.mkdtemp(prefix="hermes-test-home-"))
    agent, db = _agent(home, "s-live")
    announced, at_first_call = [], []
    agent.user_row_committed_callback = lambda rows: announced.extend(dict(row) for row in rows)

    def first_call(*args, **kwargs):
        at_first_call.append([row["_row_id"] for row in announced])
        return _reply("ANSWER-1")

    agent.client.chat.completions.create.side_effect = first_call

    result = agent.run_conversation("PROMPT-SAME")
    assert result["final_response"] == "ANSWER-1"

    stored = [row for row in transcript_rows(db, "s-live") if row["role"] == "user"]
    assert len(stored) == 1
    assert [row["_row_id"] for row in announced] == [stored[0]["id"]], announced
    assert at_first_call and at_first_call[0] == [stored[0]["id"]], "the row must be announced before the model call"
    assert announced[0]["content"] == "PROMPT-SAME"

    # A second turn with the same words is a second row, announced on its own; nothing earlier is re-announced.
    agent.run_conversation("PROMPT-SAME", conversation_history=result["messages"])
    stored = [row for row in transcript_rows(db, "s-live") if row["role"] == "user"]
    assert [row["_row_id"] for row in announced] == [row["id"] for row in stored]
    assert len({row["_row_id"] for row in announced}) == 2


def _turn(authority):
    from gateway.run_turn_runner import TurnRunner
    turn = TurnRunner.__new__(TurnRunner)
    turn._ctx = SimpleNamespace(
        source=SimpleNamespace(platform=None), mute_notification_reply=False, progress_callback=None,
        native_tool_start_callback=None, voice_ack_callback=None, _voice_ack_guild=[None],
        _native_slack_task_cards=False, native_tool_complete_callback=None, _step_callback_sync=None,
        _hooks_ref=SimpleNamespace(loaded_hooks=[]), _status_callback_sync=None, _event_callback_sync=None,
        _status_adapter=None, session_key="route", user_config={}, _thinking_enabled=False, agent_holder=[None],
        tools_holder=[None], process_task_id=None, process_baseline=None, run_generation=0, voice_turn=False,
        _run_still_current=lambda: True)
    turn._approval_owner = (authority, "s", 7)
    turn._runner = SimpleNamespace(
        _service_tier=None, _consume_pending_turn_sidecar_notes=lambda key: [],
        _reply_will_be_spoken=lambda source, kind: False)
    turn._make_bg_review_callbacks = lambda: (lambda message: None, lambda: None)
    turn._clarify_callback_sync = lambda *a, **k: None
    turn._notice_callback_sync = lambda *a, **k: None
    turn._attach_session_title_callback = lambda agent, ctx: None
    return turn


def test_the_turn_publishes_only_the_visible_projection_of_each_committed_user_row():
    from agent.context_compressor import MODEL_ONLY_DISPLAY_METADATA_KEY
    from gateway.run_turn_runner import TurnRunner
    published = []
    authority = SimpleNamespace(
        profile_id="default", adopt_agent=lambda *a: None,
        publish_execution=lambda sid, gen, kind, payload: published.append((sid, gen, kind, payload)) or True)
    turn = _turn(authority)
    agent = SimpleNamespace()
    TurnRunner._wire_turn_agent_callbacks(turn, agent, {}, None, None, None, False)

    callback = getattr(agent, "user_row_committed_callback", None)
    assert callable(callback), "the authority's turn must wire the committed-user-row sink"

    internal = {"api_content": "MODEL-ONLY-BYTES", "_db_row_snapshot": "snap", "_canonical_row": {"x": 1}}
    callback([
        {"role": "user", "content": "QUESTION-A", "_row_id": 41, "timestamp": 1.5,
         "display_metadata": {"submission_id": "sub-a"}, **internal},
        {"role": "user", "content": "HIDDEN-B", "_row_id": 42, "display_kind": "hidden"},
        {"role": "user", "content": "MERGE-C", "_row_id": 43,
         "display_metadata": {MODEL_ONLY_DISPLAY_METADATA_KEY: True}},
        {"role": "user", "content": "[System: model switched]", "_row_id": 44},
        {"role": "user", "content": "resume note", "_row_id": 45, "display_kind": "auto_continue"},
        {"role": "user", "content": "QUESTION-A", "_row_id": 46},
    ])

    assert [(sid, gen, kind) for sid, gen, kind, _ in published] == [("s", 7, "message.user")] * 2
    first, second = (payload["message"] for *_, payload in published)
    assert first == {"role": "user", "text": "QUESTION-A", "timestamp": 1.5, "row_id": 41,
                     "display_metadata": {"submission_id": "sub-a"}}
    assert second == {"role": "user", "text": "QUESTION-A", "row_id": 46}

    # A muted notification turn publishes no user row; a turn with no approval owner wires none.
    turn._ctx.mute_notification_reply = True
    TurnRunner._wire_turn_agent_callbacks(turn, agent, {}, None, None, None, False)
    assert agent.user_row_committed_callback is None
    turn._ctx.mute_notification_reply = False
    turn._approval_owner = None
    TurnRunner._wire_turn_agent_callbacks(turn, agent, {}, None, None, None, False)
    assert agent.user_row_committed_callback is None
