"""Matrix renders slash-command confirmations as reaction cards."""

import types
from unittest.mock import AsyncMock

import pytest

from approval import slash_confirm
from gateway.config import PlatformConfig
from gateway.platforms.base import SendResult


@pytest.mark.asyncio
async def test_reaction_answers_pending_slash_confirm(monkeypatch):
    monkeypatch.setenv("MATRIX_ALLOWED_USERS", "@user:example.org")
    from plugins.platforms.matrix.adapter import MatrixAdapter

    adapter = MatrixAdapter(PlatformConfig(enabled=True, token="tok", extra={"homeserver": "https://matrix.example.org"}))
    adapter._user_id = "@bot:example.org"
    adapter._client = object()
    adapter.send = AsyncMock(return_value=SendResult(success=True, message_id="$card"))
    adapter._send_reaction = AsyncMock(return_value=None)
    handler = AsyncMock(return_value="done")
    slash_confirm.register("sess-slash", "7", "new", handler, authority={})

    result = await adapter.send_slash_confirm("!room:example.org", "Confirm /new", "Confirm?", "sess-slash", "7")
    await adapter._on_reaction(types.SimpleNamespace(
        sender="@user:example.org", event_id="$react", room_id="!room:example.org",
        content={"m.relates_to": {"event_id": "$card", "key": "♾️"}}))

    assert result.success
    handler.assert_awaited_once_with("always")
    adapter.send.assert_awaited_with("!room:example.org", "done", reply_to="$card")
