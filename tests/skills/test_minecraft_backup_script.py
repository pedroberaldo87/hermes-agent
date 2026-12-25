"""Run the backup script the minecraft-modpack-server skill tells the agent to install."""
import os
from pathlib import Path
import re
import subprocess

import pytest

SKILL = Path(__file__).resolve().parents[2] / "optional-skills/gaming/minecraft-modpack-server/SKILL.md"

# Answers ``--version`` like the chosen tar, otherwise leaves an archive behind and exits with TAR_STATUS.
TAR_STUB = """#!/bin/sh
[ "$1" = --version ] && echo "$TAR_VERSION" && exit 0
echo partial > "$2"
exit "$TAR_STATUS"
"""


@pytest.mark.platforms("posix")
@pytest.mark.parametrize("tar_version, tar_status, archived", [
    ("tar (GNU tar) 1.35", 2, False),
    ("bsdtar 3.5.3", 1, False),
    ("tar (GNU tar) 1.35", 1, True),  # a file changed while a running server was being archived
])
def test_backup_prunes_only_after_an_archive_was_created(tmp_path, tar_version, tar_status, archived):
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
        os.utime(backups / name, (946684800, 946684800))

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    tar = bin_dir / "tar"
    tar.write_text(TAR_STUB, encoding="utf-8")
    tar.chmod(0o755)

    env = {"HOME": str(home), "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
           "TAR_VERSION": tar_version, "TAR_STATUS": str(tar_status)}
    result = subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True, timeout=30, check=False)

    left = {p.name for p in backups.iterdir()}
    assert (result.returncode == 0) is archived
    assert ("Saved:" in result.stdout) is archived
    if archived:
        assert len(left) == 24 and len(left - old) == 1 and all(n.endswith(".tar.gz") for n in left)
    else:
        assert left == old
