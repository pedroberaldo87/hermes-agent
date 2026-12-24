"""Canonical response retry identity is fixed before concurrent admission."""
import asyncio

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer


@pytest.mark.asyncio
async def test_concurrent_changed_conversation_cannot_replace_response_key(api, owner):
    api._api_key = 'identity-fixture'
    started = asyncio.Event()
    release = asyncio.Event()
    calls = []

    async def handle(event):
        from gateway.session_results import execution_result
        calls.append(event.text)
        started.set()
        if event.text == 'first':
            await release.wait()
        execution_result.get()['result'] = {'final_response': 'first answer', 'messages': []}
        return 'first answer'

    owner.runner._handle_message = handle
    app = web.Application()
    app.router.add_post('/v1/responses', api._handle_responses)
    headers = {'Idempotency-Key': 'same-request', 'X-Hermes-Session-Key': 'first-room',
               'Authorization': 'Bearer identity-fixture'}
    async with TestClient(TestServer(app)) as client:
        first = asyncio.create_task(client.post('/v1/responses', json={'input': 'first'}, headers=headers))
        await asyncio.wait_for(started.wait(), 5)
        try:
            changed = await client.post('/v1/responses', json={'input': 'different'},
                headers={**headers, 'X-Hermes-Session-Key': 'second-room'})
            assert changed.status == 409
        finally:
            release.set()
        original = await first
        assert original.status == 200
        saved = await original.json()
        replay = await client.post('/v1/responses', json={'input': 'first'}, headers=headers)
        assert await replay.json() == saved
        changed_target = await client.post('/v1/responses', json={'input': 'first'},
            headers={**headers, 'X-Hermes-Session-Key': 'second-room'})
        assert changed_target.status == 409
    assert calls == ['first']


def test_unsent_truncation_keeps_the_fingerprint_of_records_stored_before_it_was_keyed():
    from gateway.platforms.api_server import _make_request_fingerprint
    from gateway.platforms.api_server_openai_routes import _responses_fingerprint_keys
    legacy_keys = ("input", "instructions", "previous_response_id", "conversation", "conversation_history",
                   "model", "provider", "model_options", "tools")
    body = {"input": "hi", "model": "m"}
    assert _make_request_fingerprint(body, keys=_responses_fingerprint_keys(body)) == \
        _make_request_fingerprint(body, keys=legacy_keys)
    truncated = dict(body, truncation="auto")
    assert _make_request_fingerprint(truncated, keys=_responses_fingerprint_keys(truncated)) != \
        _make_request_fingerprint(body, keys=_responses_fingerprint_keys(body))


@pytest.mark.asyncio
@pytest.mark.parametrize('stream', [False, True])
async def test_claim_recorded_without_its_answer_refuses_an_exact_retry_without_running_it(api, owner, stream):
    import json
    calls = []
    async def handle(event):
        calls.append(event.text)
        return 'answer'
    owner.runner._handle_message = handle
    app = web.Application()
    app.router.add_post('/v1/responses', api._handle_responses)
    body, headers = {'input': 'work'}, {'Idempotency-Key': 'claimed-before-upgrade'}
    async with TestClient(TestServer(app)) as client:
        assert (await client.post('/v1/responses', json=body, headers=headers)).status == 200
        store = api._current_response_store()
        key, data = store._conn.execute("SELECT response_id, data FROM responses WHERE response_id LIKE 'idem:%'").fetchone()
        # An older release left only its claim: the outcome of that attempt is unknown.
        store._conn.execute('UPDATE responses SET data=? WHERE response_id=?',
                            (json.dumps({'fingerprint': json.loads(data)['fingerprint']}), key))
        store._conn.commit()
        retry = await client.post('/v1/responses', json={**body, 'stream': stream}, headers=headers)
        assert retry.status == 409
        assert (await retry.json())['error']['code'] == 'unknown_execution'
    assert calls == ['work']


@pytest.mark.asyncio
async def test_keyed_chat_retry_that_changes_tools_or_tool_choice_conflicts(api, owner):
    api._api_key = 'identity-fixture'

    async def handle(event):
        from gateway.session_results import execution_result
        execution_result.get()['result'] = {'final_response': 'first answer', 'messages': []}
        return 'first answer'

    owner.runner._handle_message = handle
    app = web.Application()
    app.router.add_post('/v1/chat/completions', api._handle_chat_completions)
    headers = {'Idempotency-Key': 'pay-once', 'X-Hermes-Session-Id': 'tools-identity',
               'Authorization': 'Bearer identity-fixture'}
    # A client that truncates text can leave half an emoji in a tool; the request must still be answered.
    lookup = {'type': 'function', 'function': {'name': 'lookup', 'description': 'cut \ud83d',
                                               'parameters': {'type': 'object'}}}
    body = {'messages': [{'role': 'user', 'content': 'charge the card'}], 'tools': [lookup], 'tool_choice': 'auto'}
    async with TestClient(TestServer(app)) as client:
        assert (await client.post('/v1/chat/completions', json=body, headers=headers)).status == 200
        for changed in ({**body, 'tool_choice': 'none'}, {**body, 'tools': [lookup, lookup]},
                        {'messages': body['messages']}):
            assert (await client.post('/v1/chat/completions', json=changed, headers=headers)).status == 409
        assert (await client.post('/v1/chat/completions', json=body, headers=headers)).status == 200


def test_client_tools_digest_does_not_stop_a_lossless_steer():
    from gateway.platforms.api_server_run_busy import _steers_losslessly
    plain = {'history': None, 'settings': {}}
    head = {'payload': {'text': 'a', 'api_turn_v1': {**plain, 'client_tools_digest': 'digest'}}}
    assert _steers_losslessly({'payload': {'text': 'b', 'api_turn_v1': plain}}, head)


def test_tool_choice_is_part_of_a_responses_retry_identity():
    from gateway.platforms.api_server import _make_request_fingerprint
    from gateway.platforms.api_server_openai_routes import _responses_fingerprint_keys
    auto, none = ({'input': 'charge the card', 'tool_choice': choice} for choice in ('auto', 'none'))
    assert _make_request_fingerprint(auto, keys=_responses_fingerprint_keys(auto)) != \
        _make_request_fingerprint(none, keys=_responses_fingerprint_keys(none))
