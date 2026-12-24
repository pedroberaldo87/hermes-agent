"""A replaced bot token restarts the provider's message ids inside the same chat and session."""
from types import SimpleNamespace

import pytest

from gateway.session_ingress_media import connector_scoped_request_id


def _payload(connector, text, timestamp):
    return {'text': text, 'native_text_v1': {'timestamp': timestamp, 'provenance': {'connector': connector}}}


@pytest.mark.parametrize('incoming, expected', [
    (_payload('new-bot', 'good morning', 't2'), '7:connector:new-bot'),
    (_payload('old-bot', 'good morning', 't2'), '7'),  # same bot, changed content: still a conflict
    (_payload('new-bot', 'hello', 't1'), '7'),  # the same message redelivered
])
def test_only_another_connectors_reuse_of_a_message_id_gets_its_own_identity(incoming, expected):
    row = SimpleNamespace(payload=_payload('old-bot', 'hello', 't1'))
    store = SimpleNamespace(admissions=SimpleNamespace(find=lambda **_: row))
    assert connector_scoped_request_id(
        store, principal_id='p', session_id='s', request_id='7', payload=incoming) == expected
