"""The packaged-node ``npm install`` behind a stdio MCP spawn must not open a console window."""
import subprocess

from pm import user_facing
from tools.mcp import transport


def test_packaged_npm_install_runs_with_the_windows_hide_flags(tmp_path, monkeypatch):
    npm_dir = tmp_path / "npm"
    (npm_dir / "node_modules" / "npm" / "bin").mkdir(parents=True)
    (npm_dir / "node_modules" / "npm" / "bin" / "npm-cli.js").write_text("", encoding="utf-8")
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    monkeypatch.setattr(user_facing, "applies", lambda: True)
    monkeypatch.setattr(user_facing, "_sealed_dirs", lambda name: [str(npm_dir)])
    monkeypatch.setattr(transport.shutil, "which", lambda *_a, **_k: "node.exe")
    monkeypatch.setattr(transport, "windows_hide_flags", lambda: 0x08000000)
    seen: list[dict] = []

    def fake_run(argv, **kwargs):
        seen.append(kwargs)
        return subprocess.CompletedProcess(argv, 1, "", "offline")

    monkeypatch.setattr(transport.subprocess, "run", fake_run)

    assert transport._packaged_npx_entry(str(npm_dir / "npx.cmd"), ["-y", "some-mcp"]) is None
    assert [kwargs["creationflags"] for kwargs in seen] == [0x08000000]
