"""``complete.path`` on the shared gateway: the sidecar's path / ``@`` listing, rooted in one session's folder.

The Ink TUI asks its canonical connection for composer completions. The listing is the sidecar's own
(``tui_gateway/methods_complete.py``); its root is the session's frozen policy cwd (the profile's
terminal cwd for a session without one, as ``@`` expansion does), never a cwd the client sends.
"""
import asyncio
import json
import os
from pathlib import Path

from gateway.session_busy_controls import authorize
from persistence.core.errors import AuthorityRefusal


async def complete_path(connection, ref, params):
    if (set(params) - {'session_id', 'profile', 'word', 'cwd'}
            or any(not isinstance(value, str) for value in params.values())):
        raise AuthorityRefusal('invalid_params')
    word = params.get('word', '')
    if not word or not ref.session_id:
        return {'items': []}
    authority = connection.authority
    if ref.session_id not in authority.sessions:
        raise AuthorityRefusal('not_found')
    authorize(connection, ref, params, 'session:read')
    from gateway.session_policy import policy_for_source, terminal_uses_host_cwd
    source = authority.sessions[ref.session_id].source
    policy = policy_for_source(authority.runner, source)
    if policy is None and source is None:  # a history mount, which runs nothing
        return {'items': []}
    if policy is not None and not terminal_uses_host_cwd(json.loads(policy.terminal_json)):
        # A remote or sandboxed backend's tree is not this host's; completion is advisory, so nothing.
        return {'items': []}
    # The listing helpers are bound onto the sidecar module's globals (method_ctx.bind_module).
    from tui_gateway import server

    def listing():
        from agent.runtime_scope import bind_profile_scope
        from gateway.session_context_refs import _inbound_cwd
        from terminal_backends.terminal_scope import terminal_env
        # Carries the launch profile's env-only TERMINAL_* (systemd, Docker), so an ssh backend set there
        # never reads as local.
        with bind_profile_scope(Path(authority.profile_id)):
            if policy is not None:
                root = policy.cwd
            elif terminal_uses_host_cwd({name: terminal_env(name) for name in (
                    'TERMINAL_ENV', 'TERMINAL_DOCKER_MOUNT_CWD_TO_WORKSPACE')}):
                # api_server and messaging sessions have no frozen policy: the @-expander's root applies.
                # A configured ``~/...`` cwd stays unexpanded in the scope; the expander expands it too.
                root = os.path.expanduser(_inbound_cwd(authority.runner, source))
            else:
                return []
            return server._path_completion_items(word, root, None, True)

    return {'items': await asyncio.to_thread(listing)}
