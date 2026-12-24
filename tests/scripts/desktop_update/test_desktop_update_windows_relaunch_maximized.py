"""The relaunched Desktop keeps its maximized state: ``SW_RESTORE`` only un-minimizes.

Runs the real ``Show-RelaunchedWindow`` from ``windows.ps1`` against a recording stand-in for user32.
"""
from __future__ import annotations

from pathlib import Path
import subprocess

import pytest

SCRIPT = Path(__file__).resolve().parent.parent.parent.parent / "scripts/desktop-update/windows.ps1"
PROBE = r"""
param($Script)
Add-Type -Namespace HermesHandoff -Name Win32 -MemberDefinition @'
public static bool Iconic;
public static string Calls = "";
public static bool IsIconic(System.IntPtr h) { return Iconic; }
public static bool ShowWindow(System.IntPtr h, int c) { Calls += "show " + c + ";"; return true; }
public static bool SetForegroundWindow(System.IntPtr h) { Calls += "front;"; return true; }
'@
$ast = [System.Management.Automation.Language.Parser]::ParseFile($Script, [ref]$null, [ref]$null)
$fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
    $n.Name -eq 'Show-RelaunchedWindow' }, $true)
Invoke-Expression $fn.Extent.Text
foreach ($iconic in $false, $true) {
    [HermesHandoff.Win32]::Iconic = $iconic
    [HermesHandoff.Win32]::Calls = ""
    Show-RelaunchedWindow ([System.IntPtr]1)
    Write-Output ([HermesHandoff.Win32]::Calls)
}
"""


@pytest.mark.platforms("windows")
def test_relaunch_focus_restores_only_a_minimized_window(tmp_path: Path) -> None:
    probe = tmp_path / "probe.ps1"
    probe.write_text(PROBE, encoding="utf-8")

    out = subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(probe), str(SCRIPT)],
        capture_output=True, text=True, timeout=120, check=True,
    ).stdout.split()

    assert out == ["front;", "show", "9;front;"]
