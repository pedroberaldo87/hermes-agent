"""A tap on a relay clarify card whose waiter already ended must not be acked as a success."""
import pytest

from agent.i18n import t
from gateway.relay.prompt_resolvers import resolve_clarify


class _Adapter:
    def __init__(self):
        self.acks = []

    def _send_lifecycle_ack(self, chat_id, text, metadata):
        self.acks.append(text)


@pytest.mark.asyncio
@pytest.mark.parametrize("option_id", ["c0", "other", "bogus"])
async def test_late_answer_says_the_prompt_is_no_longer_waiting(option_id):
    adapter = _Adapter()

    await resolve_clarify(adapter, {"clarify_id": "gone", "choices": ["Yes", "No"]}, option_id, "c1", {})

    assert adapter.acks == [t("platform.relay.prompt_expired")]
