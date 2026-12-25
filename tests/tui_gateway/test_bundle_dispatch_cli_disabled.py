"""A TUI/desktop ``/<bundle>`` honours ``skills.platform_disabled.cli`` (#168090)."""

from unittest.mock import patch


def test_bundle_dispatch_skips_a_skill_disabled_for_cli(tmp_path, monkeypatch):
    import agent.skill_bundles as sb_mod
    import agent.skill_commands as sc_mod
    import gateway.run
    from tui_gateway import server

    for name in ("HERMES_BUNDLES_DIR", "HERMES_PLATFORM", "HERMES_SESSION_PLATFORM",
                 "HERMES_SESSION_SOURCE", "HERMES_CRON_SESSION", "_HERMES_GATEWAY"):
        monkeypatch.delenv(name, raising=False)
    # The Desktop backend inside the gateway process: skill_view alone would not refuse the skill here.
    monkeypatch.setattr(gateway.run, "_gateway_runner_ref", lambda: object())
    profile = tmp_path / "profile"
    external = tmp_path / "external"
    for name in ("kept", "hidden"):
        skill_dir = external / name
        skill_dir.mkdir(parents=True)
        (skill_dir / "SKILL.md").write_text(
            f"---\nname: {name}\ndescription: {name}.\n---\n\nBODY OF {name}\n", encoding="utf-8")
    (profile / "skill-bundles").mkdir(parents=True)
    (profile / "skill-bundles" / "pack.yaml").write_text("name: pack\nskills: [kept, hidden]\n", encoding="utf-8")
    (profile / "config.yaml").write_text(
        f"skills:\n  external_dirs:\n    - {external}\n  platform_disabled:\n    cli: [hidden]\n",
        encoding="utf-8")
    sid = "bundle-cli-disabled"
    monkeypatch.setitem(server._sessions, sid, {"session_key": sid, "agent": None, "profile_home": str(profile)})

    with (
        patch("tools.skills_tool.SKILLS_DIR", tmp_path / "no-local-skills"),
        patch.object(sb_mod, "_bundles_cache", {}),
        patch.object(sb_mod, "_bundles_cache_mtime", None),
        patch.object(sc_mod, "_skill_commands_by_key", {}),
    ):
        resp = server.handle_request({
            "id": "r1", "method": "command.dispatch", "params": {"name": "pack", "arg": "go", "session_id": sid}})

    assert "error" not in resp, resp
    message = resp["result"]["message"]
    assert "BODY OF kept" in message
    assert "BODY OF hidden" not in message
