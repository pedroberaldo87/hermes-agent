"""Tests for opt-in cleanup of temporary progress bubbles.

When ``display.platforms.<plat>.cleanup_progress: true`` is set for a
platform whose adapter supports message deletion (e.g. Telegram), the
tool-progress bubble, "⏳ Working — N min" heartbeats, and status-callback
messages sent during a run are deleted after the final response is
delivered.

Failed runs skip cleanup so the bubbles remain as breadcrumbs.
Adapters without ``delete_message`` silently no-op.
"""

import asyncio
import importlib
import inspect as _inspect
import sys
import time
import types
from types import SimpleNamespace

import pytest

from gateway.config import Platform, PlatformConfig


async def _fire_post_delivery_cb(cb):
    """Invoke a popped post-delivery callback, awaiting if it's async.

    Chained registrations return an async wrapper; single registrations
    return the raw sync callable. Either way, await any awaitable result.
    """
    result = cb()
    if _inspect.isawaitable(result):
        await result
from gateway.platforms.base import BasePlatformAdapter, SendResult
from gateway.session import SessionSource


# ---------------------------------------------------------------------------
# Test fakes — mirror those in test_run_progress_topics.py but add a
# delete_message implementation that records ids instead of hitting a bot.
# ---------------------------------------------------------------------------


class CleanupCaptureAdapter(BasePlatformAdapter):
    """Adapter that records every delete_message call for inspection."""

    _next_mid = 100

    def __init__(self, platform=Platform.TELEGRAM):
        super().__init__(PlatformConfig(enabled=True, token="***"), platform)
        self.sent = []
        self.edits = []
        self.deleted = []

    async def connect(self, *, is_reconnect: bool = False) -> bool:
        return True

    async def disconnect(self) -> None:
        return None

    def _mint_id(self) -> str:
        CleanupCaptureAdapter._next_mid += 1
        return str(CleanupCaptureAdapter._next_mid)

    async def send(self, chat_id, content, reply_to=None, metadata=None) -> SendResult:
        mid = self._mint_id()
        self.sent.append(
            {"chat_id": chat_id, "content": content, "message_id": mid, "metadata": metadata}
        )
        return SendResult(success=True, message_id=mid)

    async def edit_message(self, chat_id, message_id, content) -> SendResult:
        self.edits.append({"chat_id": chat_id, "message_id": message_id, "content": content})
        return SendResult(success=True, message_id=message_id)

    async def delete_message(self, chat_id, message_id) -> bool:
        self.deleted.append({"chat_id": chat_id, "message_id": str(message_id)})
        return True

    async def send_typing(self, chat_id, metadata=None) -> None:
        return None

    async def stop_typing(self, chat_id) -> None:
        return None

    async def get_chat_info(self, chat_id: str):
        return {"id": chat_id}


class ProgressAgent:
    """Emits two tool-progress events and returns a normal final response."""

    def __init__(self, **kwargs):
        self.tool_progress_callback = kwargs.get("tool_progress_callback")
        self.tools = []

    def run_conversation(self, message, conversation_history=None, task_id=None):
        cb = self.tool_progress_callback
        if cb is not None:
            cb("tool.started", "terminal", "pwd", {})
            time.sleep(0.2)
            cb("tool.started", "terminal", "ls", {})
            time.sleep(0.2)
        return {"final_response": "done", "messages": [], "api_calls": 1}


class FailingAgent:
    def __init__(self, **kwargs):
        self.tool_progress_callback = kwargs.get("tool_progress_callback")
        self.tools = []

    def run_conversation(self, message, conversation_history=None, task_id=None):
        cb = self.tool_progress_callback
        if cb is not None:
            cb("tool.started", "terminal", "pwd", {})
            time.sleep(0.2)
        # Empty final_response + failed=True is the shape the gateway
        # actually returns on provider errors (see gateway/run.py where
        # failed keys are only propagated when final_response is empty).
        return {
            "final_response": "",
            "messages": [],
            "api_calls": 1,
            "failed": True,
            "error": "simulated provider failure",
        }


def _make_runner(adapter):
    gateway_run = importlib.import_module("gateway.run")
    GatewayRunner = gateway_run.GatewayRunner
    runner = object.__new__(GatewayRunner)
    runner.adapters = {adapter.platform: adapter}
    runner._voice_mode = {}
    runner._prefill_messages = []
    runner._ephemeral_system_prompt = ""
    runner._reasoning_config = None
    runner._provider_routing = {}
    runner._fallback_model = None
    runner._session_db = None
    runner._running_agents = {}
    runner.hooks = SimpleNamespace(loaded_hooks=False)
    runner.config = SimpleNamespace(
        thread_sessions_per_user=False,
        group_sessions_per_user=False,
        stt_enabled=False,
    )
    return runner


def _install_fakes(
    monkeypatch,
    agent_cls,
    *,
    cleanup_on: bool,
    cleanup_platform: Platform = Platform.TELEGRAM,
):
    """Wire up the module stubs every _run_agent test needs."""
    monkeypatch.setenv("HERMES_TOOL_PROGRESS_MODE", "all")

    fake_dotenv = types.ModuleType("dotenv")
    fake_dotenv.load_dotenv = lambda *a, **k: None
    monkeypatch.setitem(sys.modules, "dotenv", fake_dotenv)

    fake_run_agent = types.ModuleType("run_agent")
    fake_run_agent.AIAgent = agent_cls
    monkeypatch.setitem(sys.modules, "run_agent", fake_run_agent)
    import tools.terminal_tool

    gateway_run = importlib.import_module("gateway.run")
    monkeypatch.setattr(gateway_run, "_resolve_runtime_agent_kwargs", lambda: {"api_key": "fake"})

    # Wire the per-platform cleanup_progress flag via the config loader the
    # gateway actually reads (``_load_gateway_config`` returns user config).
    cfg = {
        "display": {
            "platforms": {
                cleanup_platform.value: {"cleanup_progress": True},
            }
        }
    } if cleanup_on else {}
    monkeypatch.setattr(gateway_run, "_load_gateway_config", lambda: cfg)
    return gateway_run


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_messaging_agent_forwards_checkpoint_config(monkeypatch, tmp_path):
    """Writable gateway agents must receive the configured checkpoint limits."""
    captured = {}

    class CheckpointCaptureAgent(ProgressAgent):
        def __init__(self, **kwargs):
            captured.update(kwargs)
            super().__init__(**kwargs)

    adapter = CleanupCaptureAdapter()
    runner = _make_runner(adapter)
    gateway_run = _install_fakes(
        monkeypatch, CheckpointCaptureAgent, cleanup_on=False,
    )
    monkeypatch.setattr(gateway_run, "_hermes_home", tmp_path)
    monkeypatch.setattr(
        gateway_run,
        "_load_gateway_config",
        lambda: {
            "checkpoints": {
                "enabled": True,
                "max_snapshots": 9,
                "max_total_size_mb": 444,
                "max_file_size_mb": 6,
            }
        },
    )

    source = SessionSource(platform=Platform.TELEGRAM, chat_id="-1001")
    result = await runner._run_agent(
        message="hello",
        context_prompt="",
        history=[],
        source=source,
        session_id="sess-checkpoints",
        session_key="agent:main:telegram:group:-1001",
    )

    assert result["final_response"] == "done"
    assert captured["checkpoints_enabled"] is True
    assert captured["checkpoint_max_snapshots"] == 9
    assert captured["checkpoint_max_total_size_mb"] == 444
    assert captured["checkpoint_max_file_size_mb"] == 6


@pytest.mark.asyncio
async def test_cleanup_chains_with_existing_callback(monkeypatch, tmp_path):
    """When a bg-review-style callback is already registered, the cleanup
    callback chains with it — both fire, neither clobbers the other."""
    adapter = CleanupCaptureAdapter()
    runner = _make_runner(adapter)
    gateway_run = _install_fakes(monkeypatch, ProgressAgent, cleanup_on=True)
    monkeypatch.setattr(gateway_run, "_hermes_home", tmp_path)

    source = SessionSource(platform=Platform.TELEGRAM, chat_id="-1001")
    session_key = "agent:main:telegram:group:-1001"

    pre_existing_fired = []

    def _preexisting_callback() -> None:
        pre_existing_fired.append(True)

    # Pre-register a callback with the same generation the run will use
    # (run_generation=None in this test path — matches the default slot).
    adapter.register_post_delivery_callback(session_key, _preexisting_callback)

    result = await runner._run_agent(
        message="hello",
        context_prompt="",
        history=[],
        source=source,
        session_id="sess-1",
        session_key=session_key,
    )

    assert result["final_response"] == "done"
    cb = adapter.pop_post_delivery_callback(session_key)
    assert callable(cb)
    # Deletion is complete when the callback completes: no polling (a queued follow-up starts
    # right after this await).
    await _fire_post_delivery_cb(cb)

    # Both effects land: the pre-existing callback fires AND the cleanup
    # deletes at least one progress bubble.
    assert pre_existing_fired == [True]
    assert len(adapter.deleted) >= 1


class QueuedFollowupAgent:
    """Turn 1 emits progress, then a follow-up is queued; turn 2 records what the chat still showed."""

    adapter = None
    session_key = ""
    deleted_at_turn2_start = None

    def __init__(self, **kwargs):
        self.tool_progress_callback = kwargs.get("tool_progress_callback")
        self.tools = []

    def run_conversation(self, message, conversation_history=None, task_id=None, **_kwargs):
        from gateway.platforms.base import MessageEvent, MessageType
        cls = type(self)
        if message == "follow-up":
            cls.deleted_at_turn2_start = list(cls.adapter.deleted)
            return {"final_response": "second", "messages": [], "api_calls": 1}
        cb = self.tool_progress_callback
        cb("tool.started", "terminal", "pwd", {})
        from tests.waiting import wait_until
        wait_until(lambda: cls.adapter.sent, timeout=5, what="progress bubble delivered")
        cls.adapter._pending_messages[cls.session_key] = MessageEvent(
            text="follow-up", message_type=MessageType.TEXT,
            source=SessionSource(platform=Platform.TELEGRAM, chat_id="-1001"))
        return {"final_response": "first", "messages": [], "api_calls": 1}


@pytest.mark.asyncio
async def test_queued_followup_starts_after_prior_turn_bubbles_are_deleted(monkeypatch, tmp_path):
    """The queued follow-up path returns before the normal-path cleanup registration; turn 1's
    progress bubbles must still be deleted, and deleted BEFORE turn 2 begins."""
    adapter = CleanupCaptureAdapter()
    runner = _make_runner(adapter)
    gateway_run = _install_fakes(monkeypatch, QueuedFollowupAgent, cleanup_on=True)
    monkeypatch.setattr(gateway_run, "_hermes_home", tmp_path)
    session_key = "agent:main:telegram:group:-1001"
    QueuedFollowupAgent.adapter, QueuedFollowupAgent.session_key = adapter, session_key
    QueuedFollowupAgent.deleted_at_turn2_start = None

    result = await runner._run_agent(
        message="hello", context_prompt="", history=[],
        source=SessionSource(platform=Platform.TELEGRAM, chat_id="-1001"),
        session_id="sess-1", session_key=session_key,
    )

    assert result["final_response"] == "second"
    progress_ids = {m["message_id"] for m in adapter.sent if m["content"] != "first"}
    assert progress_ids
    assert QueuedFollowupAgent.deleted_at_turn2_start is not None
    assert {d["message_id"] for d in QueuedFollowupAgent.deleted_at_turn2_start} >= progress_ids


class HeldSendAdapter(CleanupCaptureAdapter):
    """Holds every progress send open until the queued follow-up's turn starts."""

    def __init__(self):
        super().__init__()
        self.loop = self.release = None
        self.send_started = __import__("threading").Event()

    async def send(self, chat_id, content, reply_to=None, metadata=None) -> SendResult:
        if content not in ("first", "second"):
            self.send_started.set()
            await self.release.wait()
        return await super().send(chat_id, content, reply_to=reply_to, metadata=metadata)


class HeldSendAgent(QueuedFollowupAgent):
    def run_conversation(self, message, conversation_history=None, task_id=None, **_kwargs):
        from gateway.platforms.base import MessageEvent, MessageType
        from tests.waiting import wait_until
        cls, adapter = type(self), type(self).adapter
        if message == "follow-up":
            adapter.loop.call_soon_threadsafe(adapter.release.set)
            return {"final_response": "second", "messages": [], "api_calls": 1}
        self.tool_progress_callback("tool.started", "terminal", "pwd", {})
        wait_until(adapter.send_started.is_set, timeout=5, what="progress send in flight")
        adapter._pending_messages[cls.session_key] = MessageEvent(
            text="follow-up", message_type=MessageType.TEXT,
            source=SessionSource(platform=Platform.TELEGRAM, chat_id="-1001"))
        return {"final_response": "first", "messages": [], "api_calls": 1}


@pytest.mark.asyncio
async def test_progress_send_in_flight_at_handoff_never_leaves_a_bubble(monkeypatch, tmp_path):
    """A progress send still open when a queued follow-up takes over either lands before the
    cleanup snapshot or never lands: no bubble from the finished turn outlives it."""
    adapter = HeldSendAdapter()
    adapter.loop, adapter.release = asyncio.get_running_loop(), asyncio.Event()
    runner = _make_runner(adapter)
    gateway_run = _install_fakes(monkeypatch, HeldSendAgent, cleanup_on=True)
    monkeypatch.setattr(gateway_run, "_hermes_home", tmp_path)
    session_key = "agent:main:telegram:group:-1001"
    HeldSendAgent.adapter, HeldSendAgent.session_key = adapter, session_key

    await runner._run_agent(
        message="hello", context_prompt="", history=[],
        source=SessionSource(platform=Platform.TELEGRAM, chat_id="-1001"),
        session_id="sess-1", session_key=session_key,
    )
    for _ in range(20):
        await asyncio.sleep(0)
    progress_ids = {m["message_id"] for m in adapter.sent if m["content"] not in ("first", "second")}
    assert progress_ids <= {d["message_id"] for d in adapter.deleted}


@pytest.mark.asyncio
async def test_one_slow_delete_does_not_strand_the_other_bubbles(monkeypatch):
    """Cleanup runs under the post-delivery timeout; a hung delete must not use it all."""
    from gateway import run_turn_bubble_cleanup as cleanup
    from gateway.platforms.base_post_delivery import run_post_delivery_callback

    class HungFirstDelete(CleanupCaptureAdapter):
        async def delete_message(self, chat_id, message_id) -> bool:
            if message_id == "1":
                await asyncio.Event().wait()
            return await super().delete_message(chat_id, message_id)

    monkeypatch.setattr(cleanup, "DELETE_TIMEOUT_SECONDS", 0.05, raising=False)
    adapter = HungFirstDelete()
    turn_ctx = SimpleNamespace(
        _cleanup_adapter=adapter, _cleanup_msg_ids=["1", "2"], session_key="k", _cleanup_progress=True,
        source=SimpleNamespace(chat_id="-1001"), run_generation=None)
    cleanup.register_bubble_cleanup({"final_response": "done"}, turn_ctx)
    await run_post_delivery_callback(adapter.pop_post_delivery_callback("k"), timeout=5)
    assert [d["message_id"] for d in adapter.deleted] == ["2"]


@pytest.mark.asyncio
@pytest.mark.parametrize("sent, final_id, deleted", [
    (True, "9", ["1", "2"]),
    (False, None, []),
    (True, "1", ["2"]),
])
async def test_cleanup_follows_the_reply_delivery_verdict(sent, final_id, deleted):
    """Bubbles stay when the reply did not send, and the reply's own id is never deleted."""
    from gateway import run_turn_bubble_cleanup as cleanup
    from gateway.platforms.base import SendResult
    from gateway.platforms.base_post_delivery import delivery_verdict, run_post_delivery_callback

    adapter = CleanupCaptureAdapter()
    turn_ctx = SimpleNamespace(
        _cleanup_adapter=adapter, _cleanup_msg_ids=["1", "2"], session_key="k", _cleanup_progress=True,
        source=SimpleNamespace(chat_id="-1001"), run_generation=None)
    cleanup.register_bubble_cleanup({"final_response": "done"}, turn_ctx)
    with delivery_verdict() as verdict:
        verdict.record(SendResult(success=sent, message_id=final_id))
        await run_post_delivery_callback(adapter.pop_post_delivery_callback("k"), timeout=5)
    assert sorted(d["message_id"] for d in adapter.deleted) == deleted


@pytest.mark.asyncio
async def test_a_partial_or_replaced_delivery_is_incomplete_although_it_reports_success():
    """A post that lost chunks, and a failure notice posted in place of a file."""
    from gateway.platforms.base import SendResult
    from gateway.platforms.base_post_delivery import delivery_verdict

    with delivery_verdict() as verdict:
        verdict.record(SendResult(success=True, message_id="9", raw_response={"warnings": ["chunk lost"]}))
    assert verdict.incomplete

    adapter = CleanupCaptureAdapter()
    with delivery_verdict() as verdict:
        await adapter.send_document("-1001", "/report.pdf")  # no native upload: the base notice
    assert verdict.incomplete


@pytest.mark.asyncio
@pytest.mark.parametrize("length, cut", [(3500, False), (3501, True)])
async def test_a_plain_text_fallback_that_cuts_the_reply_is_incomplete(monkeypatch, length, cut):
    """The fallback after a refused formatted send keeps only the first 3500 characters."""
    from gateway.platforms.base import SendResult
    from gateway.platforms.base_post_delivery import delivery_verdict

    adapter = CleanupCaptureAdapter()
    send = adapter.send
    refusals = [SendResult(success=False, error="bad request: can't parse entities")]

    async def refuse_first(chat_id, content, reply_to=None, metadata=None):
        return refusals.pop() if refusals else await send(chat_id, content, reply_to, metadata)

    monkeypatch.setattr(adapter, "send", refuse_first)
    with delivery_verdict() as verdict:
        result = await adapter._send_with_retry("-1001", "x" * length)
    assert result.success
    assert verdict.incomplete is cut


@pytest.mark.asyncio
async def test_an_attachment_dropped_in_staging_marks_the_delivery_incomplete():
    """A file dropped before upload has no send result, yet the reply did not fully arrive."""
    from gateway.platforms.base import MessageEvent, _ExtractedResponse
    from gateway.platforms.base_post_delivery import delivery_verdict

    adapter = CleanupCaptureAdapter()
    event = MessageEvent(text="", source=SessionSource(platform=Platform.TELEGRAM, chat_id="-1001"))
    extracted = _ExtractedResponse(
        text_content="", images=[], media_files=[], local_files=[], force_document_attachments=False,
        pre_extract="MEDIA:/report.pdf", staging_failed=True)
    with delivery_verdict() as verdict:
        await adapter._deliver_attachments(event, extracted, {}, anything_sent=True, record_delivery=lambda _r: None)
    assert verdict.incomplete


@pytest.mark.asyncio
@pytest.mark.parametrize("ends", ["cancelled", "uncommitted"])
async def test_a_drain_turn_whose_reply_never_goes_out_keeps_its_bubbles(tmp_path, monkeypatch, ends):
    """No adapter task awaits the turn, and it is cancelled or its settlement is lost."""
    from gateway import run_turn_bubble_cleanup as cleanup, session_ingress, session_settlement_recovery
    from gateway.config import GatewayConfig
    from gateway.session import SessionStore
    from gateway.session_authority import LiveSession, initialize_session_authority
    from gateway.session_contract import SessionRef, Submission
    from gateway.session_controls import AuthorityConnection
    from tests.fixtures.storage_seed import seed_session
    from tests.waiting import async_wait_until

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    store = SessionStore(tmp_path / "sessions", GatewayConfig())
    adapter = CleanupCaptureAdapter()
    source = SessionSource(platform=Platform.TELEGRAM, chat_id="-1001")
    runner = SimpleNamespace(
        _session_db=store.persistence, session_store=store, _draining=False, _handle_message=None,
        _adapter_for_source=lambda _source: adapter)

    async def execute(owner, ref, row):
        cleanup.register_bubble_cleanup({"final_response": "done"}, SimpleNamespace(
            _cleanup_adapter=adapter, _cleanup_msg_ids=["1", "2"], session_key="k", _cleanup_progress=True,
            source=source, run_generation=None))
        session_ingress._take_post_delivery(owner, row["admission_id"], SimpleNamespace(source=source), "k")
        if ends == "cancelled":
            raise asyncio.CancelledError
        return "done"

    async def lose_the_write(*_args):
        raise OSError("settlement write failed")

    monkeypatch.setattr("gateway.session_finite.execute_finite_admission", execute)
    monkeypatch.setattr(session_settlement_recovery, "settle_with_retry", lose_the_write)
    seed_session(store.persistence, "s", "telegram")
    try:
        authority = await initialize_session_authority(runner, profile_id="p", instance_id="owner-1")
        authority.sessions["s"] = live = LiveSession(source, "s")
        peer = SimpleNamespace(write=lambda _frame: True)
        actor = AuthorityConnection(authority, peer, {"user_id": "human"}).actor
        await authority.submit(actor, Submission("head", SessionRef("p", "s"), {"text": "HEAD"}, "queue"))
        await async_wait_until(lambda: live.task is not None and live.task.done(), what="drain ended")
        assert authority.post_delivery == {} and adapter._post_delivery_callbacks == {}  # the slot was fired
        assert adapter.deleted == []
    finally:
        store.close_all_db_handles()


@pytest.mark.asyncio
async def test_a_pause_notice_sent_in_place_of_the_reply_is_an_incomplete_delivery():
    """The adapter task awaiting a lost turn sends a notice, which must not clean up the turn's bubbles."""
    from gateway.platforms.base import MessageEvent
    from gateway.platforms.base_post_delivery import delivery_verdict
    from gateway.session_contract import SessionRef
    from gateway.session_ingress import admit_message
    from persistence.core.errors import AuthorityRefusal

    source = SessionSource(platform=Platform.TELEGRAM, chat_id="-1001")
    refused = asyncio.get_running_loop().create_future()
    refused.set_exception(AuthorityRefusal("unknown_execution"))

    async def admit_native(_event):
        return SimpleNamespace(admission_id="a", status="queued", ref=SessionRef("p", "s"))

    started = SimpleNamespace(status="started", outcome=None)
    authority = SimpleNamespace(
        admit_native=admit_native, native_waiters=set(), waiters={"a": refused},
        persistence=SimpleNamespace(admissions=SimpleNamespace(get=lambda **_kw: started)),
        sessions={"s": SimpleNamespace(source=source, pause_notified=False, pause_notified_at=0.0)})
    with delivery_verdict() as verdict:
        notice = await admit_message(authority, MessageEvent(text="hi", source=source))
    assert "/discard" in notice
    assert verdict.incomplete


@pytest.mark.asyncio
async def test_hung_sender_delays_the_followup_by_at_most_the_cap(monkeypatch):
    """A sender whose cancel-time flush never returns holds the handoff for the cap, not forever."""
    from gateway import run_turn_bubble_cleanup as cleanup

    async def _hung_sender():
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            await asyncio.Event().wait()  # cancel-time edit that never returns

    monkeypatch.setattr(cleanup, "DELETE_TIMEOUT_SECONDS", 0.1)
    sender = asyncio.ensure_future(_hung_sender())
    await asyncio.sleep(0)
    # The 0.1 s cap is what returns; without it the outer bound expires and the test fails.
    await asyncio.wait_for(cleanup.settle_turn_senders(sender, None), timeout=5)
    await asyncio.sleep(0)
    assert sender.done()


@pytest.mark.asyncio
async def test_cancelling_the_turn_during_the_sender_wait_starts_no_followup():
    """A cancel aimed at the turn (shutdown, /stop) while it waits on its senders must propagate."""
    from gateway import run_turn_bubble_cleanup as cleanup

    release = asyncio.Event()

    async def _slow_sender():
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            await release.wait()

    events = []

    async def _turn(sender):
        await cleanup.settle_turn_senders(sender)
        events.append("follow-up started")

    sender = asyncio.ensure_future(_slow_sender())
    await asyncio.sleep(0)
    turn = asyncio.ensure_future(_turn(sender))
    for _ in range(5):
        await asyncio.sleep(0)
    turn.cancel()
    with pytest.raises(asyncio.CancelledError):
        await turn
    assert events == []
    release.set()
    await asyncio.sleep(0)
