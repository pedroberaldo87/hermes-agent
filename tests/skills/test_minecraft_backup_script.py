"""Run the backup script the minecraft-modpack-server skill tells the agent to install."""
import os
from pathlib import Path
import re
import shutil
import subprocess

import pytest

SKILL = Path(__file__).resolve().parents[2] / "optional-skills/gaming/minecraft-modpack-server/SKILL.md"


@pytest.mark.skipif(os.name == "nt" or not shutil.which("bash"), reason="needs a POSIX bash")
def test_failed_tar_keeps_old_backups_and_reports_failure(tmp_path):
    blocks = re.findall(r"```bash\n(.*?)```", SKILL.read_text(encoding="utf-8"), re.DOTALL)
    script = tmp_path / "backup.sh"
    script.write_text(next(b for b in blocks if "MAX_BACKUPS=" in b), encoding="utf-8")

    home = tmp_path / "home"
    (home / "minecraft-server/server/world").mkdir(parents=True)
    backups = home / "minecraft-server/backups"
    backups.mkdir()
    old = {f"world_2000-01-01_00-00-{i:02d}.tar.gz" for i in range(24)}
    for name in old:
        (backups / name).write_bytes(b"good")

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    tar = bin_dir / "tar"  # leaves a partial archive behind, then fails like a full disk
    tar.write_text('#!/bin/sh\necho partial > "$2"\nexit 2\n', encoding="utf-8")
    tar.chmod(0o755)

    env = {"HOME": str(home), "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}"}
    result = subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True, timeout=30)

    assert result.returncode != 0
    assert "Saved:" not in result.stdout
    assert {p.name for p in backups.iterdir()} == old
