"""Tool-progress bubbles are mid-turn sends: their metadata carries the interim marker (#102271)."""
import pytest

from gateway.config import Platform
from gateway.run import GatewayRunner
from gateway.session import SessionSource


@pytest.mark.parametrize("platform", [Platform.TELEGRAM, Platform.DISCORD])
def test_progress_metadata_is_marked_as_an_interim_send(platform):
    runner = object.__new__(GatewayRunner)
    source = SessionSource(platform=platform, chat_id="c1", chat_type="group")

    progress, _reply_to, _status = runner._run_agent_progress_threading(source, "m1", False)

    assert progress["_interim_send"] is True
