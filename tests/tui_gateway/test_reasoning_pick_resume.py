"""A reasoning pick on a profile-following chat keeps the provenance resume needs (#157266)."""

import json
import threading
import types

import pytest

from tui_gateway import server


def _session(model, **extra):
    return {
        "agent": types.SimpleNamespace(model=model, provider="nous"), "session_key": "session-key",
        "history": [], "history_lock": threading.Lock(), "history_version": 0, "running": False,
        "attached_images": [], "image_counter": 0, "cols": 80, "slash_worker": None, "show_reasoning": False,
        "tool_progress_mode": "all", "follow_profile_config": True, **extra,
    }


@pytest.fixture
def pick(monkeypatch):
    """Pick ``medium`` through ``config.set`` on the given session."""
    monkeypatch.setattr(server, "_persist_live_session_runtime", lambda _session: None)
    monkeypatch.setattr(server, "_emit_session_info", lambda *_args: None)

    def _pick(session):
        server._sessions["sid"] = session
        response = server.handle_request({
            "id": "1", "method": "config.set",
            "params": {"session_id": "sid", "key": "reasoning", "value": "medium"},
        })
        assert response["result"]["value"] == "medium"

    yield _pick
    server._sessions.pop("sid", None)


def test_session_reasoning_pick_survives_resume_of_a_profile_following_chat(monkeypatch, pick):
    monkeypatch.setattr(server, "_config_model_target", lambda: ("profile/model", "nous"))
    session = _session("profile/model")

    pick(session)
    row = {"model": "profile/model", "model_config": json.dumps({
        "follow_profile_config": True, "reasoning_config": session["create_reasoning_override"],
        "composer_override_profile": session.get("composer_override_profile"),
    })}

    assert server._stored_session_runtime_overrides(row)["reasoning_config_override"]["effort"] == "medium"


@pytest.mark.parametrize("marker", [None, {"model": "old/model", "provider": "nous"}])
def test_session_reasoning_pick_does_not_pin_a_model_the_profile_moved_off(monkeypatch, pick, marker):
    monkeypatch.setattr(server, "_config_model_target", lambda: ("new/model", "nous"))
    session = _session("old/model", composer_override_profile=marker)

    pick(session)

    assert session["composer_override_profile"] == marker


def test_a_profile_model_change_drops_the_marker_of_a_reasoning_pick(monkeypatch, pick):
    monkeypatch.setattr(server, "_config_model_target", lambda: ("profile/model", "nous"))
    session = _session("profile/model", config_model_seen=("profile/model", "nous"))
    pick(session)
    monkeypatch.setattr(server, "_config_model_target", lambda: ("new/model", "nous"))
    monkeypatch.setattr(server, "_apply_model_switch",
                        lambda *_args, **_kwargs: setattr(session["agent"], "model", "new/model"))

    server._sync_agent_model_with_config("sid", session)
    assert session["composer_override_profile"] is None

    pick(session)
    assert session["composer_override_profile"] == {"model": "new/model", "provider": "nous"}


def test_session_reasoning_pick_replaces_a_marker_left_with_no_pin(monkeypatch, pick):
    monkeypatch.setattr(server, "_config_model_target", lambda: ("profile/model", "nous"))
    session = _session("profile/model", composer_override_profile={"model": "old/model", "provider": "nous"})

    pick(session)

    assert session["composer_override_profile"] == {"model": "profile/model", "provider": "nous"}


def test_session_reasoning_pick_does_not_mark_an_unmarked_pin_left_behind(monkeypatch, pick):
    monkeypatch.setattr(server, "_config_model_target", lambda: ("new/model", "nous"))
    session = _session("old/model", model_override={"model": "old/model", "provider": "nous"},
                       config_model_seen=("new/model", "nous"))

    pick(session)

    assert session.get("composer_override_profile") is None


def test_a_pick_made_before_the_build_beats_the_stored_level(monkeypatch, pick):
    monkeypatch.setattr(server, "_config_model_target", lambda: ("profile/model", "nous"))
    monkeypatch.setattr(server, "_overrides_have_routable_provider", lambda _overrides: True)
    session = _session("profile/model", agent=None, resume_runtime_overrides={
        "reasoning_config_override": {"enabled": True, "effort": "high"}})

    pick(session)

    kwargs = server._deferred_build_agent_kwargs(session, session_db=None)
    assert kwargs["reasoning_config_override"]["effort"] == "medium"


def test_session_reasoning_pick_after_a_failed_profile_model_switch_pins_nothing(monkeypatch, pick):
    def _refuse(*_args, **_kwargs):
        raise ValueError("no key for the new model")

    monkeypatch.setattr(server, "_config_model_target", lambda: ("new/model", "nous"))
    monkeypatch.setattr(server, "_apply_model_switch", _refuse)
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)
    session = _session("old/model", config_model_seen=("old/model", "nous"))
    server._sync_agent_model_with_config("sid", session)

    pick(session)

    assert session.get("composer_override_profile") is None
