"""Behaviour of the bundled github skill's shell helper and curl recipes (#160826)."""

from pathlib import Path
import re
import subprocess

import pytest


SKILL = Path(__file__).resolve().parents[2] / "skills/software-development/github"

pytestmark = pytest.mark.platforms("linux", "macos")


def _stub(bindir: Path, name: str, body: str) -> None:
    exe = bindir / name
    exe.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8")
    exe.chmod(0o755)


def _bash(script: str, tmp_path: Path) -> subprocess.CompletedProcess[str]:
    env = {"PATH": f"{tmp_path}:/usr/bin:/bin", "HOME": str(tmp_path)}
    return subprocess.run(["bash", "-c", script], cwd=tmp_path, env=env,
                          capture_output=True, text=True, check=False)


def test_gh_route_exports_a_token_for_the_curl_recipes(tmp_path):
    # Without --hostname, gh answers for its default host, which may be an Enterprise one.
    _stub(tmp_path, "gh", 'case "$1 $2" in "api user") echo octocat;; "auth token") '
          '[ "$3 $4" = "--hostname github.com" ] && echo example-token || echo enterprise-token;; esac')

    result = _bash(f'. "{SKILL}/scripts/gh-env.sh" >/dev/null; echo "$GH_AUTH_METHOD $GITHUB_TOKEN"', tmp_path)

    assert result.stdout.strip() == "gh example-token"


@pytest.mark.parametrize(("response", "deleted"), [
    ('{"merged": true}', True),
    ('{"message": "Pull Request is not mergeable"}', False),
])
def test_curl_merge_recipe_deletes_the_branch_only_after_a_merge(tmp_path, response, deleted):
    text = (SKILL / "references/pr-workflow.md").read_text(encoding="utf-8")
    recipe = next(block for block in re.findall(r"```bash\n(.*?)```", text, re.DOTALL)
                  if "/pulls/$PR_NUMBER/merge" in block)
    _stub(tmp_path, "curl", f"echo '{response}'")
    _stub(tmp_path, "git", 'echo "$@" >> git.log; [ "$1" = branch ] && echo feature; exit 0')

    _bash(recipe.replace("<number>", "1"), tmp_path)

    log = tmp_path / "git.log"
    calls = log.read_text(encoding="utf-8") if log.exists() else ""
    assert ("push origin --delete" in calls) is deleted
