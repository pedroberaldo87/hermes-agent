"""Slack thread context shows member mentions by display name, like the live message does."""

from unittest.mock import AsyncMock

import pytest

from tests.gateway.test_slack_thread_context_allowlist import _context, _wired_adapter


@pytest.mark.asyncio
async def test_thread_context_resolves_member_mentions():
    adapter = _wired_adapter("  group_allow_from: ['*']\n", messages=[
        {"ts": "100.0", "user": "U_INSIDER", "text": "please cc <@U01234567>"},
        {"ts": "101.0", "user": "U_BOT", "bot_id": "B_SELF", "text": "will do, <@U01234567>"},
    ])
    adapter._resolve_user_name = AsyncMock(
        side_effect=lambda uid, **_: {"U01234567": "Dana"}.get(uid, uid))

    content = await _context(adapter)

    assert "U_INSIDER: please cc @Dana" in content
    assert "[assistant] will do, @Dana" in content
    assert "<@U01234567>" not in content
