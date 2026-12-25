"""Moving a draft session's workspace after a model switch refreshes its cached system prompt."""

import types

import pytest

from tui_gateway import server


@pytest.mark.parametrize("switched, used, rebuilt", [
    (True, False, True),
    (True, True, False),
    (False, False, False),
])
def test_moving_a_draft_refreshes_its_cached_system_prompt(monkeypatch, tmp_path, switched, used, rebuilt):
    history = [{"role": "user", "content": f"{server._MODEL_SWITCH_MARKER_PREFIX}m.]"}] if switched else []
    if used:
        history.append({"role": "user", "content": "hello"})
    refreshed = []
    monkeypatch.setattr(server, "_register_session_cwd", lambda _session: None)
    monkeypatch.setattr(server, "_persist_session_cwd_and_schedule_git_meta", lambda _session, _cwd: None)
    monkeypatch.setattr(server, "_persist_live_session_system_prompt", refreshed.append)
    agent = types.SimpleNamespace(_cached_system_prompt="old folder", _cached_system_prompt_static="old",
                                  _context_cwd_is_launch_artifact=True)
    session = {"session_key": "draft", "agent": agent, "history": history}

    server._set_session_cwd(session, str(tmp_path))

    assert refreshed == ([session] if rebuilt else [])
    assert agent._cached_system_prompt == (None if rebuilt else "old folder")
    # The rebuild must read the new folder's context files, also for a draft created with no chosen folder.
    assert agent._context_cwd_is_launch_artifact is (not rebuilt)
