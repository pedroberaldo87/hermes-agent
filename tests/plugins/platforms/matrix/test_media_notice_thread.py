"""A media failure notice is posted in the thread the attachment was meant for."""

from unittest.mock import AsyncMock, MagicMock

import pytest

from tests.gateway.test_matrix import _make_adapter


@pytest.mark.asyncio
async def test_missing_local_media_notice_stays_in_thread(tmp_path):
    adapter = _make_adapter()
    adapter.warning_notifications_enabled = lambda *args, **kwargs: True
    adapter.send = AsyncMock(return_value=MagicMock())
    metadata = {"thread_id": "$root"}

    await adapter._send_local_file("!room:example.org", str(tmp_path / "missing.png"), "m.image",
                                   metadata=metadata)

    assert adapter.send.await_args.kwargs["metadata"] == metadata
