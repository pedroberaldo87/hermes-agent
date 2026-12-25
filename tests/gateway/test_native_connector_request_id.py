"""A replaced Telegram bot token restarts the message ids inside the same chat and session (#159392).

The new bot's ids matched rows the old bot had admitted, so its messages were refused
``admission_conflict``. Real GatewayRunner + SessionAuthority + SQLite; the transport is stubbed.
"""
from datetime import datetime, timedelta

import pytest

from tests.gateway.test_native_redelivery_after_restart import _gateway, _settled, _wire


async def _authority(runner, adapter):
    from gateway.session_authority import initialize_session_authority
    from hermes_constants import get_hermes_home
    authority = await initialize_session_authority(runner, profile_id=str(get_hermes_home()), instance_id='swap')
    _wire(runner, adapter)
    return authority


def _rows(authority, request_id):
    admissions = authority.persistence.admissions
    session_id = admissions.match(request_id=request_id)[0].target_session_id
    return admissions.list(session_id=session_id, pending_only=False)


@pytest.mark.asyncio
async def test_a_replacement_bot_reusing_a_message_id_is_answered(tmp_path, monkeypatch):
    from gateway.platforms.event import MessageEvent
    runner, adapter, sent, calls = await _gateway(tmp_path, monkeypatch)
    source = adapter.build_source(chat_id='42', chat_type='dm', user_id='42')
    now = datetime.now()
    old = MessageEvent(text='hello', source=source, message_id='7', timestamp=now - timedelta(minutes=2))
    new = MessageEvent(text='good morning', source=source, message_id='7', timestamp=now - timedelta(minutes=1))
    redelivered = MessageEvent(text=new.text, source=source, message_id='7', timestamp=new.timestamp)
    try:
        authority = await _authority(runner, adapter)
        await adapter.handle_message(old)
        await _settled(adapter, sent, calls, want=lambda: 'the answer' in sent)
        adapter.config.token = 'replacement-bot'
        await adapter.handle_message(new)
        await _settled(adapter, sent, calls, want=lambda: sent.count('the answer') == 2)
        answers = sent.count('the answer')
        await adapter.handle_message(redelivered)
        await _settled(adapter, sent, calls, want=lambda: True)
        texts = [row.payload['text'] for row in _rows(authority, '7')]
    finally:
        runner.session_store.close_all_db_handles()
    assert answers == 2, sent
    assert texts == ['hello', 'good morning'], 'the new message is admitted once, its redelivery is not'
    assert len(calls) == 2, calls


@pytest.mark.asyncio
async def test_a_redelivery_after_a_token_rotation_is_not_run_again_on_slack(tmp_path, monkeypatch):
    """Slack's ids are not counted per bot and its adapter stamps local arrival time, so the same id
    and text under a rotated token is the message already admitted, never a second run."""
    from gateway.config import Platform, PlatformConfig
    from gateway.platforms.event import MessageEvent
    from tests.gateway.test_command_bypass_active_session import _StubAdapter
    runner, telegram, sent, calls = await _gateway(tmp_path, monkeypatch)
    monkeypatch.setenv('SLACK_ALLOWED_USERS', 'U42')
    adapter = _StubAdapter(PlatformConfig(enabled=True, token='fixture', typing_indicator=False), Platform.SLACK)
    monkeypatch.setattr(adapter, 'send', telegram.send)
    adapter.gateway_runner = runner
    runner.adapters = {Platform.SLACK: adapter}
    source = adapter.build_source(chat_id='D42', chat_type='dm', user_id='U42')
    message_id = '1730000000.000100'
    now = datetime.now()
    try:
        authority = await _authority(runner, adapter)
        await adapter.handle_message(MessageEvent(
            text='hello', source=source, message_id=message_id, timestamp=now - timedelta(minutes=1)))
        await _settled(adapter, sent, calls, want=lambda: 'the answer' in sent)
        adapter.config.token = 'rotated-token'
        await adapter.handle_message(MessageEvent(text='hello', source=source, message_id=message_id, timestamp=now))
        await _settled(adapter, sent, calls, want=lambda: any('already received' in text for text in sent))
        rows = _rows(authority, message_id)
    finally:
        runner.session_store.close_all_db_handles()
    assert len(calls) == 1, calls
    assert [row.payload['text'] for row in rows] == ['hello']
