"""A claimed turn re-hashes its attachments off the event loop: slow file I/O there trips the liveness watchdog."""
import threading
from types import SimpleNamespace

import pytest


@pytest.mark.asyncio
async def test_claimed_turn_restores_attachments_off_the_event_loop(monkeypatch):
    from gateway import (session_completion_notes, session_ingress, session_ingress_media,
                         session_managed_worker, session_policy)
    from gateway.session_contract import SessionRef

    async def viewed(*_args):
        return None

    class Restored(Exception):
        pass

    threads = []

    def restore(_payload):
        threads.append(threading.current_thread())
        raise Restored

    monkeypatch.setattr(session_completion_notes, 'note_if_unviewed', viewed)
    monkeypatch.setattr(session_policy, 'policy_for_source', lambda *_args: None)
    monkeypatch.setattr(session_managed_worker, 'managed_policy', lambda *_args: None)
    monkeypatch.setattr(session_ingress_media, 'restore_attachments', restore)
    ref = SessionRef('p', 'attachments')
    live = SimpleNamespace(source=None, route='route')
    authority = SimpleNamespace(take_admission_raw=lambda _id: None, runner=None, native_waiters=set(),
                                sessions={ref.session_id: live})

    with pytest.raises(Restored):
        await session_ingress._execute_claimed(authority, ref, {'admission_id': 'a', 'payload': {'text': 'x'}})

    assert threads and threads[0] is not threading.current_thread()
