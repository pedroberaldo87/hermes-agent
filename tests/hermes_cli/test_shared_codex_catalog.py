"""The explicit picker may inherit Hermes' Codex grant, never an ambient login."""
import base64
import json
import socket
import time
from types import SimpleNamespace

import pytest


@pytest.mark.parametrize(('profile', 'mode'), [
    ('scv-coder', 'shared'), ('scv-revisor', 'shared'), ('scv-aprovador', 'shared'),
    *(('scv-coder', mode) for mode in ('absent', 'sibling', 'ambient', 'expired',
        'rejected', 'dead-row', 'suppressed', 'suppressed-row', 'root-suppressed',
        'shadowed', 'malformed', 'incomplete', 'external-cli', 'isolated')),
])
def test_shared_codex_catalog(tmp_path, monkeypatch, profile, mode):
    from hermes_cli import auth_codex, config, inventory

    home = tmp_path / 'home'
    root = tmp_path / 'hermes-root'
    child = tmp_path / 'standalone' if mode == 'isolated' else root / 'profiles' / profile
    child.mkdir(parents=True)
    monkeypatch.setenv('HOME', str(home))
    monkeypatch.setenv('HERMES_HOME', str(child))
    monkeypatch.setattr(config, 'load_config', lambda: {'model': {'provider': 'other'}, 'moa': {}, 'auxiliary': {}})
    for target in (socket.socket, socket):
        monkeypatch.setattr(target, 'connect' if target is socket.socket else 'getaddrinfo',
                            lambda *a, **kw: pytest.fail('catalog attempted network access'))
    def forbid_auth(*args, **kwargs):
        pytest.fail('catalog attempted runtime auth, login or refresh')

    monkeypatch.setattr('hermes_cli.auth.resolve_codex_runtime_credentials', forbid_auth)
    for name in ('resolve_codex_runtime_credentials', '_recover_codex_tokens_from_cli',
                 '_codex_login_post', 'refresh_codex_oauth_pure'):
        monkeypatch.setattr(auth_codex, name, forbid_auth)
    expiry = time.time() + (-3600 if mode == 'expired' else 3600)
    payload = base64.urlsafe_b64encode(json.dumps({'exp': expiry}).encode()).decode().rstrip('=')
    access, refresh = 'e30.' + payload + '.fixture', 'synthetic-refresh'
    tokens = {'access_token': access, 'refresh_token': '' if mode == 'incomplete' else refresh}
    slug = 'openai-codex'
    state = {'providers': {slug: {'tokens': tokens}}}
    if mode == 'rejected':
        monkeypatch.setattr(auth_codex, '_TERMINALLY_REJECTED_CODEX_GRANTS',
                            {auth_codex._refresh_grant_fingerprint(refresh)})
    if mode == 'malformed':
        tokens['access_token'] = 'not-a-codex-access-token'
    if mode == 'shadowed':
        (child / 'auth.json').write_text(json.dumps({'providers': {slug: {}}}))
    if mode in ('dead-row', 'suppressed-row'):
        state['credential_pool'] = {slug: [dict(tokens, source='device_code',
                                               last_status='dead' if mode == 'dead-row' else None)]}
    if mode == 'root-suppressed':
        state['suppressed_sources'] = {slug: ['device_code']}
    if mode in ('suppressed', 'suppressed-row'):
        (child / 'auth.json').write_text(json.dumps({'providers': {}, 'suppressed_sources': {slug: ['device_code']}}))
    if mode == 'ambient':
        monkeypatch.setenv('CLAUDE_CODE_OAUTH_TOKEN', 'only-in-environ-fixture')
        slug = 'anthropic'
    if mode not in ('absent', 'ambient'):
        owner = {'sibling': child.parent / 'other', 'external-cli': home / '.codex'}.get(mode, root)
        owner.mkdir(parents=True, exist_ok=True)
        (owner / 'auth.json').write_text(json.dumps(state if mode != 'external-cli' else {'tokens': tokens}))
    (child / 'config.yaml').write_text('model:\n  provider: other\n  default: fixture\n')

    def snapshot():
        return {p: p.read_bytes() for p in tmp_path.rglob('*') if p.is_file()}

    before = snapshot()
    row = {'slug': slug}
    actual = inventory._filter_explicit_provider_rows([row], SimpleNamespace(current_provider='other'))
    assert actual == ([row] if mode == 'shared' else [])
    # Ambient provider discovery may bootstrap unrelated profile files. It must not
    # mutate any input, create an auth store, or write either token anywhere new.
    after = snapshot()
    assert all(after.get(p) == contents for p, contents in before.items())
    assert all(p.name != 'auth.json' and access.encode() not in after[p] and refresh.encode() not in after[p]
               for p in after.keys() - before.keys())
