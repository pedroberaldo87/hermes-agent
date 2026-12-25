"""A reasoning pick on a profile-following chat survives a reload without pinning a model (#157266)."""

from __future__ import annotations

import json
import threading
import types

import pytest

from persistence_assembly import open_persistence, profile_scope
from tests.fixtures.storage_read import session_row
from tests.fixtures.storage_seed import seed_messages, seed_session
from tests.gateway.fixtures.storage_handles import close_storage_handles, storage_handle
from tui_gateway import server

_STORED = "20261224-000000-pick"
_MEDIUM = {"enabled": True, "effort": "medium"}


@pytest.fixture()
def chat(monkeypatch, tmp_path):
    """A stored Bot Chat whose row still names the route it last ran, resumed and picked over JSON-RPC."""
    home = tmp_path / "home"
    home.mkdir()
    (home / "config.yaml").write_text("model:\n  default: profile/model\n  provider: nous\n", encoding="utf-8")
    (home / ".env").write_text("", encoding="utf-8")
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr(server, "_hermes_home", str(home))
    monkeypatch.setattr(server, "_get_db", lambda: storage_handle(home))
    target = ["profile/model", "nous"]
    monkeypatch.setattr(server, "_config_model_target", lambda: tuple(target))
    monkeypatch.setattr(server, "_write_config_key", lambda *_args: None)
    for name in ("_enable_gateway_prompts", "_schedule_agent_build", "_schedule_session_cap_enforcement",
                 "_maybe_schedule_auto_continue", "_emit_session_info"):
        monkeypatch.setattr(server, name, lambda *_args, **_kwargs: None)
    monkeypatch.setattr(server, "_default_session_cwd", lambda *_args, **_kwargs: str(tmp_path))
    with open_persistence(profile_scope(home=home)) as db:
        seed_session(db, _STORED, "desktop", model="last/model", model_config={
            "model": "last/model", "provider": "nous", "follow_profile_config": True})
        seed_messages(db, _STORED, {"role": "user", "content": "hi"}, {"role": "assistant", "content": "hello"})
    known = set(server._sessions)

    def resume():
        """A cold resume from the row: the live record is popped so the next call reads the store again."""
        response = server.handle_request({"id": "1", "method": "session.resume",
                                          "params": {"session_id": _STORED, "source": "desktop"}})
        assert "error" not in response, response
        with server._sessions_lock:
            return server._sessions.pop(response["result"]["session_id"])

    def pick(session, value, **params):
        server._sessions["pick-sid"] = session
        response = server.handle_request({"id": "2", "method": "config.set", "params": {
            "session_id": "pick-sid", "key": "reasoning", "value": value, **params}})
        assert response["result"]["value"] == value, response
        server._sessions.pop("pick-sid")

    def stored():
        return json.loads(session_row(storage_handle(home), _STORED)["model_config"])

    yield types.SimpleNamespace(resume=resume, pick=pick, stored=stored, target=target)
    with server._sessions_lock:
        for sid in [s for s in server._sessions if s not in known]:
            server._sessions.pop(sid, None)


@pytest.mark.parametrize("built", [False, True], ids=["before-build", "live-agent"])
def test_pick_survives_resume_as_the_level_alone(chat, built):
    session = chat.resume()
    if built:
        session["agent"] = types.SimpleNamespace(model="profile/model", provider="nous")

    chat.pick(session, "medium")
    resumed = chat.resume()

    assert resumed["resume_runtime_overrides"] == {"reasoning_config_override": _MEDIUM}
    assert resumed["model_override"] is None and resumed["composer_override_profile"] is None
    assert "composer_override_profile" not in chat.stored()
    kwargs = server._deferred_build_agent_kwargs(resumed, session_db=None)
    assert kwargs["reasoning_config_override"] == _MEDIUM
    assert "model_override" not in kwargs and "provider_override" not in kwargs


def test_pick_is_not_restored_once_the_profile_model_changes(chat):
    chat.pick(chat.resume(), "medium")
    assert chat.resume()["resume_runtime_overrides"] == {"reasoning_config_override": _MEDIUM}

    chat.target[0] = "new/model"

    assert chat.resume()["resume_runtime_overrides"] is None


def test_global_scope_write_removes_the_stored_pick(chat):
    session = chat.resume()
    chat.pick(session, "medium")
    assert "reasoning_pick" in chat.stored()

    chat.pick(session, "low", scope="global")

    assert "reasoning_pick" not in chat.stored()
    assert chat.resume()["resume_runtime_overrides"] is None


@pytest.mark.parametrize("seen", ["profile/model", "new/model"], ids=["edited-while-open", "edited-before-build"])
def test_turn_start_sync_drops_the_pick_of_a_superseded_profile_model(monkeypatch, chat, seen):
    session = chat.resume()
    chat.pick(session, "medium")
    assert "reasoning_pick" in chat.stored()
    session.update(agent=types.SimpleNamespace(model=seen, provider="nous"), config_model_seen=(seen, "nous"))
    monkeypatch.setattr(server, "_apply_model_switch", lambda *_args, **_kwargs: None)

    chat.target[0] = "new/model"
    server._sync_agent_model_with_config("sync-sid", session)
    chat.target[0] = "profile/model"

    assert session.get("create_reasoning_override") is None
    assert chat.resume()["resume_runtime_overrides"] is None


def test_pick_made_before_the_row_exists_is_written_with_it(chat):
    session = {"session_key": "not-yet-stored", "agent": None, "follow_profile_config": True,
               "history": [], "history_lock": threading.Lock()}

    chat.pick(session, "medium")

    _model, model_config = server._workdir_row_model_config(session)
    assert model_config["reasoning_pick"] == {"reasoning_config": _MEDIUM, "profile": ["profile/model", "nous"]}
    assert "composer_override_profile" not in model_config


def test_a_pick_made_before_the_build_beats_the_stored_level(monkeypatch, chat):
    monkeypatch.setattr(server, "_overrides_have_routable_provider", lambda _overrides: True)
    session = chat.resume()
    session["resume_runtime_overrides"] = {"reasoning_config_override": {"enabled": True, "effort": "high"}}

    chat.pick(session, "medium")

    kwargs = server._deferred_build_agent_kwargs(session, session_db=None)
    assert kwargs["reasoning_config_override"] == _MEDIUM
