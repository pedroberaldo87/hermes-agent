"""The pinned Microsoft VC++ runtime PM stages app-local on Windows."""

from __future__ import annotations

import re
import shutil
import zipfile
from pathlib import Path

from pm.filesystem import retry_held
from pm.package import InstallError, machine_matches_binary

# A fresh Windows has no MSVCP140.dll; it must be at least the newest MSVC toolset of the binaries it serves.
_VC_RUNTIME = {
    "win32-x64": "https://download.visualstudio.microsoft.com/download/pr/3984a6ef-2ffc-4c07-962e-bf9e9b862819/"
                 "24a1c8dba0376d9b008ac2ba430d13c06664fc6f163511fd7866485030e289af/"
                 "Microsoft.VC.14.51.CRT.Redist.X64.base.vsix",
    "win32-arm64": "https://download.visualstudio.microsoft.com/download/pr/3984a6ef-2ffc-4c07-962e-bf9e9b862819/"
                   "4090d939c83e50ba36a3023bd46c7ea622082fadd88a42bd0a9bba445ff710c8/"
                   "Microsoft.VC.14.51.CRT.Redist.ARM64.base.vsix",
}


def _unpack_vc_runtime(name: str, archive: Path, staged: Path, target: str) -> None:
    """The target's redistributable CRT DLLs, flat. The payload also carries debug builds that
    may not be redistributed, and its ARM64 CRT folder an x64 vcruntime140_1.dll."""
    shutil.rmtree(staged, ignore_errors=True)
    staged.mkdir(parents=True, exist_ok=True)
    arch = re.escape(target.split("-")[1])
    member = re.compile(rf"Contents/VC/Redist/MSVC/[^/]+/{arch}/Microsoft\.VC\d+\.CRT/([^/\\]+\.dll)", re.IGNORECASE)
    with zipfile.ZipFile(archive) as zf:
        for info in zf.infolist():
            match = member.fullmatch(info.filename)
            if match is None:
                continue
            dll = staged / match[1].lower()
            dll.write_bytes(zf.read(info))
            if machine_matches_binary(dll, target) is False:
                retry_held(dll.unlink)
    if not (staged / "msvcp140.dll").is_file():
        raise InstallError(name, f"{archive.name} carries no {target} msvcp140.dll")
