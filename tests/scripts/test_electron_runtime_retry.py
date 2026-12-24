"""Electron preparation survives a dropped download and still gives up on a persistent one."""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
VERSION = "1.2.3"

# Stands in for Electron's install.js: fails ``FAILURES`` times, then unpacks a runtime.
INSTALLER = """
const fs = require('node:fs')
const path = require('node:path')
const attempts = path.join(__dirname, 'attempts')
const count = fs.existsSync(attempts) ? Number(fs.readFileSync(attempts, 'utf8')) + 1 : 1
fs.writeFileSync(attempts, String(count))
if (count <= FAILURES) process.exit(1)
const name = process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron'
  : process.platform === 'win32' ? 'electron.exe' : 'electron'
fs.mkdirSync(path.dirname(path.join(__dirname, 'dist', name)), { recursive: true })
fs.writeFileSync(path.join(__dirname, 'dist', name), '')
fs.writeFileSync(path.join(__dirname, 'dist/version'), 'VERSION')
fs.writeFileSync(path.join(__dirname, 'path.txt'), name)
"""


@pytest.mark.parametrize(("failures", "attempts", "succeeds"), [(1, 2, True), (9, 3, False)])
def test_electron_installer_retries_a_bounded_number_of_times(tmp_path, failures, attempts, succeeds):
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    package = tmp_path / "apps/desktop/node_modules/electron"
    package.mkdir(parents=True)
    (package / "package.json").write_text(json.dumps({"version": VERSION}), encoding="utf-8")
    (package / "install.js").write_text(
        INSTALLER.replace("FAILURES", str(failures)).replace("VERSION", VERSION), encoding="utf-8")
    (tmp_path / "apps/desktop/package.json").write_text(
        json.dumps({"devDependencies": {"electron": VERSION}}), encoding="utf-8")
    (tmp_path / "pnpm-lock.yaml").write_text(
        "lockfileVersion: '9.0'\n\nimporters:\n\n  apps/desktop:\n    devDependencies:\n"
        f"      electron:\n        specifier: {VERSION}\n        version: {VERSION}\n",
        encoding="utf-8")

    result = subprocess.run(
        [node, str(REPO / "scripts/build/electron-runtime.mjs"), "--source", str(tmp_path)],
        capture_output=True, text=True, encoding="utf-8", timeout=60, check=False)

    assert (result.returncode == 0) is succeeds, result.stderr
    assert (package / "attempts").read_text() == str(attempts)
