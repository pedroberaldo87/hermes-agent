"""An old local row another live writer holds opens read-only for its owner, then adopts once free.

The old Desktop path keeps a pre-authority ``desktop`` row leased while its tab is open (and holds a
turn lease while it runs). The Webapp opening the same chat used to get no conversation at all:
``runtime_coordination_required``, or an uncaught ``SessionTurnLeaseLostError`` (a dispatch crash).
"""
from pathlib import Path
from types import SimpleNamespace

import pytest
from persistence.core.errors import AuthorityRefusal
from persistence_assembly import store_location
from tests.fixtures.storage_holder import policy_key, raw_holder
from tests.fixtures.storage_seed import seed_messages, seed_session


async def _authority(tmp_path, monkeypatch):
    from gateway import run
    from gateway.config import GatewayConfig
    from gateway.session import SessionStore
    from gateway.session_authority import initialize_session_authority
    from gateway.session_contract import SessionActor

    monkeypatch.setenv('HERMES_HOME', str(tmp_path))
    monkeypatch.setattr(run, '_load_gateway_config', lambda: {'platform_toolsets': {'cli': []}})
    store = SessionStore(tmp_path / 'sessions', GatewayConfig())
    db = store.persistence
    seed_session(db, 'old-desktop', 'desktop', model='old', cwd=str(tmp_path))
    seed_messages(db, 'old-desktop', {'role': 'user', 'content': 'OLD_QUESTION'},
                  {'role': 'assistant', 'content': 'OLD_ANSWER'})
    runner = SimpleNamespace(session_store=store, _session_db=db, adapters={}, _draining=False)
    authority = await initialize_session_authority(runner, profile_id=str(tmp_path), instance_id='first')
    caps = frozenset({'session:create', 'session:read', 'session:submit', 'session:control'})
    native = SessionActor('native', str(tmp_path), caps, 'native-socket')
    remote = SessionActor('remote', str(tmp_path), caps, 'remote-socket')
    authority._native_legacy_transports = {native.transport_id: native}
    return authority, db, native, remote


def _adopted(db, sid):
    with raw_holder(db)._read_ctx() as conn:
        return conn.execute("SELECT 1 FROM state_meta WHERE key=?", (policy_key(sid),)).fetchone()


@pytest.mark.asyncio
async def test_open_while_old_desktop_holds_the_row_reads_it_then_adopts_when_free(tmp_path, monkeypatch):
    from gateway.session_history_mount import is_history_mount
    from gateway.session_local_migration import resume_local_target
    from hermes_cli.active_sessions import release_active_session, try_acquire_active_session

    authority, db, native, remote = await _authority(tmp_path, monkeypatch)
    lease, refusal = try_acquire_active_session(session_id='old-desktop', surface='desktop',
                                                registry_home=Path(store_location(db.scope)).parent, config={})
    assert lease is not None, refusal
    try:
        ref = resume_local_target(authority, native, 'old-desktop')
        assert ref.session_id == 'old-desktop'
        assert is_history_mount(authority.sessions['old-desktop'])
        authority.authorize(native, ref, 'session:read')
        snapshot = await authority.attach(native, ref)
        assert [m['content'] for m in snapshot.history] == ['OLD_QUESTION', 'OLD_ANSWER']
        with pytest.raises(AuthorityRefusal, match='session_read_only'):
            authority.authorize(native, ref, 'session:submit')
        # A read is not ownership: nothing adopted, and someone else still finds nothing.
        assert not _adopted(db, 'old-desktop')
        with pytest.raises(AuthorityRefusal, match='not_found'):
            resume_local_target(authority, remote, 'old-desktop')
    finally:
        release_active_session(lease)
    ref = resume_local_target(authority, native, 'old-desktop')
    assert _adopted(db, 'old-desktop')
    live = authority.sessions['old-desktop']
    assert not is_history_mount(live) and live.source is not None
    authority.authorize(native, ref, 'session:submit')


@pytest.mark.asyncio
async def test_open_during_a_running_turn_still_refuses_with_the_bounded_code(tmp_path, monkeypatch):
    # The main keeps a running turn a refusal (test_dashboard_pane_lease_adoption): only a held lease reads.
    from gateway.session_history_mount import is_history_mount
    from gateway.session_local_migration import resume_local_target

    authority, db, native, _remote = await _authority(tmp_path, monkeypatch)
    assert db.coordination.try_acquire_turn_lease(session_id='old-desktop', holder='old-desktop-turn')
    try:
        # Never the raw transcript-guard error, and no read-only mount is left behind.
        with pytest.raises(AuthorityRefusal, match='runtime_coordination_required'):
            resume_local_target(authority, native, 'old-desktop')
        live = authority.sessions.get('old-desktop')
        assert live is None or not is_history_mount(live)
        assert not _adopted(db, 'old-desktop')
    finally:
        db.coordination.release_turn_lease(session_id='old-desktop', holder='old-desktop-turn')
    resume_local_target(authority, native, 'old-desktop')
    assert _adopted(db, 'old-desktop')
    assert not is_history_mount(authority.sessions['old-desktop'])


@pytest.mark.asyncio
async def test_session_resume_reads_an_old_desktop_chat_another_client_holds(tmp_path, monkeypatch):
    """Through the ``session.resume`` RPC every client sends (gateway/session_controls.py), nothing this fix adds:
    while the old Desktop path holds the row (its open tab's active-session lease), its owner opening it from
    another client gets the conversation read-only, not a refusal, and the row is not adopted."""
    from gateway import run
    from gateway.config import GatewayConfig
    from gateway.session import SessionStore
    from gateway.session_authority import initialize_session_authority
    from gateway.session_controls import AuthorityConnection
    from hermes_cli.active_sessions import release_active_session, try_acquire_active_session

    monkeypatch.setenv('HERMES_HOME', str(tmp_path))
    monkeypatch.setattr(run, '_load_gateway_config', lambda: {'platform_toolsets': {'gui': []}})
    store = SessionStore(tmp_path / 'sessions', GatewayConfig())
    db = store.persistence
    seed_session(db, 'old-desktop', 'desktop', model='old', cwd=str(tmp_path))
    seed_messages(db, 'old-desktop', {'role': 'user', 'content': 'OLD_QUESTION'},
                  {'role': 'assistant', 'content': 'OLD_ANSWER'})
    runner = SimpleNamespace(session_store=store, _session_db=db, adapters={}, _draining=False,
                             _cached_agent_for=lambda route: None)
    runner._adapter_for_source = lambda source: runner.adapters.get(source.platform)
    authority = await initialize_session_authority(runner, profile_id=str(tmp_path), instance_id='first')
    owner = AuthorityConnection(authority, object(), {'provider': 'local', 'user_id': 'native',
                                                      'profile_id': str(tmp_path), 'instance_id': 'first'})
    lease, refusal = try_acquire_active_session(session_id='old-desktop', surface='desktop',
                                                registry_home=Path(store_location(db.scope)).parent, config={})
    assert lease is not None, refusal
    try:
        resumed = await owner.dispatch({'id': 1, 'method': 'session.resume', 'params': {'session_id': 'old-desktop'}})
    finally:
        release_active_session(lease)
    assert resumed.get('result', {}).get('session_id') == 'old-desktop', resumed
    assert [m['content'] for m in resumed['result']['messages']] == ['OLD_QUESTION', 'OLD_ANSWER']
    assert not _adopted(db, 'old-desktop')
