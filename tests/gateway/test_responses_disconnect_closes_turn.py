"""A client that leaves before any reply text must not leave the stored history on an open request."""
import asyncio
import time
import uuid
from unittest.mock import MagicMock, patch

import pytest

from gateway.config import PlatformConfig
from gateway.platforms import api_server as api_mod


@pytest.mark.asyncio
async def test_stream_disconnect_before_any_text_closes_the_stored_turn():
    """A client that hangs up during a tool call, before any reply text, must
    not leave the stored history ending on an open user request."""
    adapter = api_mod.APIServerAdapter(PlatformConfig(enabled=True, extra={}))
    fake_request = MagicMock()
    fake_request.headers = {}
    writes = {"n": 0}

    class _DisconnectingStreamResponse:
        async def prepare(self, req):
            pass

        async def write(self, payload):
            # response.created goes out; the tool call event finds the client gone.
            writes["n"] += 1
            if writes["n"] >= 2:
                raise ConnectionResetError("simulated client disconnect")

    stream_q = api_mod.ThreadSafeAsyncQueue()
    stream_q.put_nowait(("__tool_started__", {
        "tool_call_id": "call_1", "name": "terminal", "arguments": {"command": "sleep 20"}}))

    release = asyncio.Event()  # the agent is still busy in its tool when the client leaves
    agent_task = asyncio.ensure_future(release.wait())
    response_id = f"resp_{uuid.uuid4().hex[:28]}"

    with patch.object(api_mod.web, "StreamResponse", return_value=_DisconnectingStreamResponse()):
        await adapter._write_sse_responses(
            request=fake_request,
            response_id=response_id,
            model="hermes-agent",
            created_at=int(time.time()),
            stream_q=stream_q,
            agent_task=agent_task,
            agent_ref=[None],
            conversation_history=[],
            user_message="restart the service",
            instructions=None,
            conversation=None,
            store=True,
            session_id=None,
        )
    release.set()

    history = adapter._response_store.get(response_id)["conversation_history"]
    assert [m["role"] for m in history] == ["user", "assistant"]
    assert history[-1]["content"]
