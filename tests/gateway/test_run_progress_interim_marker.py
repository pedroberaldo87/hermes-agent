"""Tool-progress bubbles are mid-turn sends: their metadata carries the interim marker (#102271)."""
import pytest

from gateway.config import Platform
from gateway.run import GatewayRunner
from gateway.session import SessionSource
from tests.gateway.relay.test_relay_live_cards import _connected_adapter


@pytest.mark.parametrize("platform", [Platform.TELEGRAM, Platform.DISCORD])
def test_progress_metadata_is_marked_as_an_interim_send(platform):
    runner = object.__new__(GatewayRunner)
    source = SessionSource(platform=platform, chat_id="c1", chat_type="group")

    progress, _reply_to, _status = runner._run_agent_progress_threading(source, "m1", False)

    assert progress["_interim_send"] is True


@pytest.mark.asyncio
async def test_relay_progress_edit_and_typing_frames_drop_the_private_marker():
    adapter, stub = _connected_adapter()
    frames = []

    async def record(action, platform=None):
        frames.append(action)
        return {"success": True, "message_id": "m1"}

    stub.send_outbound = record
    metadata = {"thread_id": "t1", "_interim_send": True}

    await adapter.edit_message("c1", "m1", "working", metadata=metadata)
    await adapter.send_typing("c1", metadata=metadata)

    assert [frame["op"] for frame in frames] == ["edit", "typing"]
    assert all("_interim_send" not in frame["metadata"] for frame in frames)
    assert metadata["_interim_send"] is True  # the progress lane reuses its dict for the next bubble
