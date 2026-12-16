"""SCV admission on the real Kanban dispatcher and a disposable board."""
from __future__ import annotations

import json
import os
import platform
import shutil
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli import kanban_db_connect as kbc
from hermes_cli import kanban_db_dispatch as dispatch


@pytest.fixture
def board(tmp_path, monkeypatch, all_assignees_spawnable):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("HERMES_KANBAN_DB", str(tmp_path / "board.db"))
    monkeypatch.setattr(dispatch, "_memory_pressure_level", lambda: "normal")
    with kbc.connect_closing() as conn:
        yield conn


def test_scv_without_environment_never_claims_or_spawns(board):
    tid = kb.create_task(board, title="SCV · volta 2", assignee="scv-coder",
                         body="Prova: passou\n## Volta 2", priority=10)
    other = kb.create_task(board, title="unrelated", assignee="worker-a")
    calls = []

    def spawn(task, workspace, *, board):
        calls.append(task.id)

    dispatch.dispatch_once(board, spawn_fn=spawn, max_spawn=1)
    assert calls == [other]
    for _ in range(3):
        assert kb.claim_task(board, tid) is None
        dispatch.dispatch_once(board, spawn_fn=spawn, max_spawn=1)
    assert calls == [other]
    assert kb.list_runs(board, tid) == []
    target = kb.get_task(board, tid)
    assert target and target.consecutive_failures == 0 and target.status == "todo"
    parents = kb.parent_ids(board, tid)
    assert len(parents) == 1
    preparation = kb.get_task(board, parents[0])
    assert preparation and preparation.assignee == "case"


def test_pytest_report_must_not_contain_a_doctype(tmp_path):
    from hermes_cli import kanban_scv_environment as scv

    report = tmp_path / "result.xml"
    cases = '<testsuite><testcase name="passing"/></testsuite>'
    report.write_text(cases, encoding="utf-8")
    assert scv._cases("xml", tmp_path, []) == 1
    report.write_text(f"<!DOCTYPE testsuite>{cases}", encoding="utf-8")
    with pytest.raises(scv.EnvironmentUnavailable, match="invalid pytest XML report"):
        scv._cases("xml", tmp_path, [])


def _proof_env(home):
    return {"PATH": "/usr/bin:/bin", "HOME": str(home), "TMPDIR": str(home), "LC_ALL": "C"}


def _stage_signed_node(runtime_dir):
    # PATH is the runtime input retained by scripts/run_tests.sh. Use it only
    # to locate candidates, not as evidence of provenance. Verify the exact
    # staged bytes before executing them; never install or inventory a host tree.
    node = runtime_dir / "node"
    env = _proof_env(runtime_dir)
    requirement = '=anchor apple generic and identifier "node" and certificate leaf[subject.OU] = "HX7739G8FX"'
    for directory in os.get_exec_path():
        if not Path(directory).is_absolute():
            continue
        candidate = shutil.which("node", path=directory)
        if candidate is None:
            continue
        node.unlink(missing_ok=True)
        copied = subprocess.run(["/bin/cp", "-c", candidate, str(node)], env=env,
                                capture_output=True, check=False, timeout=30)
        if copied.returncode != 0:
            continue
        verified = subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "-R", requirement, str(node)],
                                  env=env, capture_output=True, check=False, timeout=30)
        if verified.returncode == 0:
            return node
    pytest.fail("No Node.js Foundation-signed Node on PATH; prepare one or set SCV_PROOF_NODE to a known local binary")


@pytest.fixture(scope="module")
def proof_runtime(tmp_path_factory):
    explicit = os.environ.get("SCV_PROOF_NODE")
    if explicit is not None and not Path(explicit).is_absolute():
        pytest.fail("SCV_PROOF_NODE must be an absolute path to a prepared Node binary")
    scratch = tmp_path_factory.mktemp("scv-node")
    if explicit is None:
        binary_dir = scratch / "bin"
        binary_dir.mkdir()
        node = _stage_signed_node(binary_dir)
    else:
        node = Path(explicit).resolve(strict=True)
    runtime = json.loads(subprocess.check_output([str(node), "-p",
                         "JSON.stringify([process.versions.node,process.versions.modules,process.arch])"],
                         cwd=scratch, env=_proof_env(scratch), timeout=30))
    arch = {"aarch64": "arm64", "x86_64": "x64"}.get(platform.machine(), platform.machine())
    assert int(runtime[0].split(".")[0]) >= 22 and runtime[1].isdigit() and runtime[2] == arch, runtime
    return node, runtime


def test_automatic_runtime_rejects_unsigned_path_entry(tmp_path, monkeypatch):
    fake = tmp_path / "node"
    fake.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    fake.chmod(0o700)
    binary_dir = tmp_path / "bin"
    binary_dir.mkdir()
    monkeypatch.setenv("PATH", str(tmp_path))
    with pytest.raises(pytest.fail.Exception, match="No Node.js Foundation-signed Node"):
        _stage_signed_node(binary_dir)


def _fixture_git(source, *args):
    from hermes_cli import kanban_scv_environment as scv

    env = {**_proof_env(source.parent), "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    subprocess.run([scv.GIT, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", *args],
                   cwd=source, env=env, check=True, timeout=30)


@pytest.fixture
def prepared(tmp_path, monkeypatch, proof_runtime):
    from hermes_cli import kanban_scv_environment as scv

    source, modules = tmp_path / "work", tmp_path / "modules"
    source.mkdir()
    modules.mkdir()
    node, runtime = proof_runtime
    roots = (node.parent, modules)
    (source / "node_modules").symlink_to(modules, target_is_directory=True)
    versions = {"vite": "8.3.7", "@pierre/highlights": "0.2.0"}
    (source / "package.json").write_text(json.dumps({"dependencies": versions}))
    (source / "pnpm-lock.yaml").write_text(json.dumps({"importers": {".": {"dependencies": {
        name: {"specifier": version, "version": version} for name, version in versions.items()
    }}}}))
    test = source / "portal.test.cjs"
    locked_checks = ("const assert = require('node:assert/strict');\nconst test = require('node:test');\n"
                    "test('the locked portal dependencies are loadable', async () => {\n"
                    "  assert.equal(require('vite'), '8.3.7');\n"
                    "  assert.equal(require('@pierre/highlights'), '0.2.0');\n")
    if os.environ.get("SCV_PROOF_OUTER") != "1":
        outside = tmp_path / "unattested.txt"
        outside.write_text("synthetic private input\n")
        locked_checks += (
            "  const fs = require('node:fs');\n"
            f"  assert.throws(() => fs.readFileSync({json.dumps(str(outside))}), {{code: 'EPERM'}});\n"
            "  assert.throws(() => fs.writeFileSync('not-allowed', 'x'), {code: 'EPERM'});\n"
            "  await assert.rejects(new Promise((resolve, reject) => {\n"
            "    const server = require('node:net').createServer();\n"
            "    server.once('error', reject);\n"
            "    server.listen(0, '127.0.0.1', () => { server.close(); resolve(); });\n"
            "  }), {code: 'EPERM'});\n"
        )
    test.write_text(locked_checks + "});\n")
    if os.environ.get("SCV_PROOF_OUTER") == "1":
        # Seatbelt cannot nest and Apple Git opens /dev/null O_RDWR. Keep PROVA.md's outer
        # sandbox intact; only substitute these two OS boundaries. The standalone proof
        # runs the same Portal scenario with genuine Git and the product's inner Seatbelt.
        git_state = tmp_path / "git-head"
        git_state.write_text("a" * 40)

        def git(cwd, *args):
            assert cwd == source
            if args == ("rev-parse", "--show-toplevel"):
                return str(cwd)
            if args == ("rev-parse", "HEAD"):
                return git_state.read_text()
            if args == ("rev-parse", "HEAD", "HEAD^{tree}", "a" * 40 + "^{tree}"):
                return "\n".join((git_state.read_text(), "b" * 40, "b" * 40))
            assert args == ("merge-base", "a" * 40, git_state.read_text())
            return args[1]

        def inherited_isolation(policy, argv):
            assert "(deny network*)" in policy and "(deny file-write*)" in policy
            return argv

        monkeypatch.setattr(scv, "_git", git)
        monkeypatch.setattr(scv, "_sandbox_command", inherited_isolation)
    else:
        _fixture_git(source, "init", "-q")
        _fixture_git(source, "add", "package.json", "pnpm-lock.yaml", test.name)
        _fixture_git(source, "commit", "-qm", "fixture base")

    def install_fixture(name, version):
        package = modules / name
        package.mkdir(parents=True, exist_ok=True)
        (package / "package.json").write_text(json.dumps({"name": name, "version": version}))
        (package / "index.js").write_text(f"module.exports = '{version}';\n")

    origin = tmp_path / "origin.json"
    artifact = tmp_path / "candidate.mbox"
    artifact.write_text("fixture peer candidate\n")
    recipe = {"source": str(source), "base": scv._git(source, "rev-parse", "HEAD"), "cwd": ".",
              "test": test.name, "runner": "node-test", "runtime": str(node), "origin": str(origin),
              "inputs": {str(artifact): scv._file(artifact)}}

    def attest():
        origin.write_text(json.dumps({"schema": 1, "target": [platform.system(), platform.machine()],
            "runtime": runtime, "packages": versions, "roots": {str(r): scv._inventory(r, roots)[0] for r in roots},
            "manifests": {name: scv._file(source / name) for name in ("package.json", "pnpm-lock.yaml")},
        }))
        recipe["origin_sha256"] = scv._file(origin)

    def fix():
        for name, version in versions.items():
            install_fixture(name, version)
        attest()

    return recipe, source, modules, test, origin, artifact, fix, attest, install_fixture


def _finish_preparation(board, tid):
    from hermes_cli import kanban_scv_environment as scv
    preparation = scv.preparation_id(board, tid)
    assert preparation and kb.complete_task(board, preparation, summary="Fixture preparation completed")
    return preparation


def test_t_d86f96a8_mismatch_starts_nothing_then_a_single_concurrent_claim(board, prepared):
    from hermes_cli import kanban_scv_environment as scv
    recipe, source, _, _, _, _, fix, attest, install = prepared
    tid = kb.create_task(board, title="Portal fixture t_d86f96a8", assignee="scv-coder")
    calls = []

    def spawn(task, workspace, **kw):
        if task.id == tid:
            calls.append(workspace)

    install("vite", "8.3.4")
    attest()
    for _ in range(3):
        with pytest.raises(scv.EnvironmentUnavailable, match="vite: installed version"):
            scv.issue(board, tid, recipe)
        dispatch.dispatch_once(board, spawn_fn=spawn)
    install("vite", "8.3.7")
    attest()
    with pytest.raises(scv.EnvironmentUnavailable, match="@pierre/highlights: absent"):
        scv.issue(board, tid, recipe)
    assert calls == [] and kb.list_runs(board, tid) == []
    task = kb.get_task(board, tid)
    assert task and task.consecutive_failures == 0
    assert len(kb.parent_ids(board, tid)) == 1

    fix()
    assert scv.issue(board, tid, recipe) == 1
    _finish_preparation(board, tid)
    threads = threading.Barrier(2)

    def tick():
        with kbc.connect_closing() as conn:
            threads.wait(timeout=10)
            return dispatch.dispatch_once(conn, spawn_fn=spawn).spawned

    with ThreadPoolExecutor(max_workers=2) as pool:
        ticks = [pool.submit(tick), pool.submit(tick)]
        started = [item for tick in ticks for item in tick.result(timeout=30) if item[0] == tid]
    assert calls == [str(source)] and len(started) == len(kb.list_runs(board, tid)) == 1


@pytest.mark.parametrize("case", ["absent", "failed", "skipped"])
def test_only_an_executed_passing_test_issues_a_proof(board, prepared, case):
    from hermes_cli import kanban_scv_environment as scv
    recipe, _, _, test, *_rest, fix, _attest, _install = prepared
    fix()
    if case == "absent":
        test.unlink()
    elif case == "failed":
        test.write_text("require('node:test')('red', () => { throw new Error('failed assertion'); });\n")
    else:
        test.write_text("require('node:test').skip('skip fixture', () => {});\n")
    tid = kb.create_task(board, title=case, assignee="scv-coder")
    with pytest.raises(scv.EnvironmentUnavailable):
        scv.issue(board, tid, recipe)
    assert kb.claim_task(board, tid) is None
    assert kb.list_runs(board, tid) == []


@pytest.mark.parametrize("which", ["card", "head", "source", "manifest", "lock", "package", "origin", "runtime",
                                    "abi", "platform", "permission", "command", "candidate"])
def test_mutated_insumo_refuses_a_previously_proved_stage(board, prepared, monkeypatch, which):
    from hermes_cli import kanban_scv_environment as scv
    recipe, source, modules, test, origin, artifact, fix, _attest, _install = prepared
    if which == "runtime":
        # Separate reflink so mutating the executable cannot affect another test or role.
        runtime_root = source.parent / "runtime"
        runtime_root.mkdir()
        node = runtime_root / "node"
        subprocess.run(["/bin/cp", "-c", recipe["runtime"], str(node)], check=True)
        recipe["runtime"] = str(node)
        fix()
        from_original = json.loads(origin.read_text())
        from_original["roots"] = {str(root): scv._inventory(root, (runtime_root, modules))[0]
                                  for root in (runtime_root, modules)}
        origin.write_text(json.dumps(from_original))
        recipe["origin_sha256"] = scv._file(origin)
    else:
        fix()
    tid = kb.create_task(board, title="mutation", assignee="scv-coder")
    assert scv.issue(board, tid, recipe) == 1

    def change_card():
        with kb.write_txn(board):
            board.execute("UPDATE tasks SET body = ? WHERE id = ?", ("changed", tid))

    def change_head():
        if os.environ.get("SCV_PROOF_OUTER") == "1":
            (source.parent / "git-head").write_text("c" * 40)
        else:
            _fixture_git(source, "commit", "--allow-empty", "-qm", "different head")

    def change_command():
        run = scv._runner

        def changed(*args):
            argv, reporter = run(*args)
            return [*argv, "--different"], reporter

        monkeypatch.setattr(scv, "_runner", changed)

    def change_abi():
        content = json.loads(origin.read_text())
        content["runtime"][1] = "different-abi"
        origin.write_text(json.dumps(content))

    mutations = {
        "card": change_card, "head": change_head, "command": change_command, "abi": change_abi,
        "permission": lambda: source.chmod(0o500),
        "platform": lambda: monkeypatch.setattr(scv.platform, "machine", lambda: "different-platform"),
    }
    if change := mutations.get(which):
        change()
    else:
        target = {"source": test, "manifest": source / "package.json", "lock": source / "pnpm-lock.yaml",
                  "package": modules / "vite" / "index.js", "origin": origin, "runtime": Path(recipe["runtime"]),
                  "candidate": artifact}[which]
        with target.open("ab") as stream:
            stream.write(b"\nchanged\n")
    try:
        assert kb.claim_task(board, tid) is None
        assert kb.list_runs(board, tid) == []
    finally:
        if which == "permission":
            source.chmod(0o700)


def test_drift_after_claim_is_caught_immediately_before_spawn(board, prepared, monkeypatch):
    from hermes_cli import kanban_scv_environment as scv
    recipe, _, _, test, *_rest, fix, _attest, _install = prepared
    fix()
    tid = kb.create_task(board, title="pre-spawn race", assignee="scv-coder")
    assert scv.issue(board, tid, recipe) == 1
    claim = kb.claim_task

    def mutate(*args, **kwargs):
        task = claim(*args, **kwargs)
        assert task is not None
        test.write_text("// changed between claim and spawn\n")
        return task

    monkeypatch.setattr(kb, "claim_task", mutate)
    assert dispatch.dispatch_once(board, spawn_fn=lambda *a, **kw: pytest.fail("spawn on stale proof")).spawned == []
    assert kb.list_runs(board, tid) == []
    task = kb.get_task(board, tid)
    assert task and task.consecutive_failures == 0
    assert len(kb.parent_ids(board, tid)) == 1


@pytest.mark.parametrize("role,lane", [("scv-coder", "ready"), ("scv-revisor", "review"), ("scv-aprovador", "ready")])
def test_environment_loss_resumes_same_stage_without_spending_code_attempt(board, prepared, role, lane):
    from hermes_cli import kanban_scv_environment as scv
    recipe, _, _, test, *_rest, fix, _attest, _install = prepared
    fix()
    tid = kb.create_task(board, title="SCV stage", assignee="scv-coder" if lane == "review" else role)
    if lane == "review":
        assert kb.request_review(board, tid, reviewer=role)
        assert kb.claim_review_task(board, tid) is None
    else:
        assert kb.claim_task(board, tid) is None
    # Finishing a preparation without a proof cannot reopen the technical stage.
    first = _finish_preparation(board, tid)
    assert kb.recompute_ready(board) == 0
    assert kb.list_runs(board, tid) == []
    assert scv.issue(board, tid, recipe) == 1
    starts = []

    def spawn(task, _workspace, **_kw):
        if task.id == tid:
            starts.append(task.current_run_id)

    dispatch.dispatch_once(board, spawn_fn=spawn)
    live = kb.get_task(board, tid)
    assert live and live.assignee == role and starts == [live.current_run_id]
    assert not kb.block_task(board, tid, kind=scv.BLOCK_KIND, reason="stale worker", expected_run_id=-1)
    assert kb.block_task(board, tid, kind=scv.BLOCK_KIND, reason="lost read-only generation",
                         expected_run_id=live.current_run_id)
    assert not kb.block_task(board, tid, kind=scv.BLOCK_KIND, reason="duplicate", expected_run_id=live.current_run_id)
    assert kb._resume_status_from_events(board, tid) == lane
    waiting = kb.get_task(board, tid)
    assert waiting and waiting.status == "todo" and waiting.assignee == role
    assert waiting.consecutive_failures == live.consecutive_failures
    assert waiting.block_recurrences == live.block_recurrences
    assert [r.outcome for r in kb.list_runs(board, tid)] == ["dependency_wait"]
    second = scv.preparation_id(board, tid)
    assert second != first and set(kb.parent_ids(board, tid)) == {first, second}
    with pytest.raises(scv.EnvironmentUnavailable, match="unchanged environment"):
        scv.issue(board, tid, recipe)
    dispatch.dispatch_once(board, spawn_fn=spawn)
    assert len(starts) == 1 and scv.preparation_id(board, tid) == second

    test.write_text(test.read_text() + "\n// renewed source probe\n")
    assert scv.issue(board, tid, recipe) == 1
    dispatch.dispatch_once(board, spawn_fn=spawn)
    assert len(starts) == 1  # Previously prepared state still requires CASE's completion.
    assert _finish_preparation(board, tid) == second
    dispatch.dispatch_once(board, spawn_fn=spawn)
    resumed = kb.get_task(board, tid)
    assert resumed and resumed.assignee == role and len(starts) == 2

    if lane == "review":
        assert kb.request_changes(board, tid, reason="real code defect", expected_run_id=resumed.current_run_id) == (True, "scv-coder")
        assert sum(r.outcome == "changes_requested" for r in kb.list_runs(board, tid)) == 1
        assert kb.claim_task(board, tid) is None  # returned implementation cannot reuse review proof
    else:
        assert not dispatch._record_task_failure(board, tid, "real worker failure", outcome="crashed",
                                                 end_run=True, release_claim=True, failure_limit=3)
        failed = kb.get_task(board, tid)
        assert failed and failed.consecutive_failures == 1
        assert kb.claim_task(board, tid) is None  # reclaim/reentry cannot reuse the consumed proof


def test_start_guard_cannot_launch_the_same_direct_claim_twice(board, prepared):
    from hermes_cli import kanban_scv_environment as scv
    recipe, source, _, _, *_rest, fix, _attest, _install = prepared
    fix()
    tid = kb.create_task(board, title="direct pull", assignee="scv-coder")
    assert scv.issue(board, tid, recipe) == 1
    claimed = kb.claim_task(board, tid)
    assert claimed is not None
    assert scv.spawn(board, claimed, str(source), lambda: 42) == (True, 42)
    assert scv.spawn(board, claimed, str(source), lambda: pytest.fail("replayed launch")) == (False, None)


def test_runtime_abi_is_measured_and_review_cannot_adopt_the_coder_area(board, prepared):
    from hermes_cli import kanban_scv_environment as scv
    recipe, _, _, _, origin, _, fix, _attest, _install = prepared
    fix()
    changed = json.loads(origin.read_text())
    changed["runtime"][1] = "wrong-abi"
    origin.write_text(json.dumps(changed))
    recipe["origin_sha256"] = scv._file(origin)
    tid = kb.create_task(board, title="independent proof", assignee="scv-coder")
    with pytest.raises(scv.EnvironmentUnavailable, match="runtime version, ABI or architecture"):
        scv.issue(board, tid, recipe)
    assert kb.list_runs(board, tid) == []
    fix()
    assert scv.issue(board, tid, recipe) == 1
    # Put the card in review, which replaces the role but not the workspace field.
    assert kb.request_review(board, tid, reviewer="scv-revisor")
    assert kb.claim_review_task(board, tid) is None
    with pytest.raises(scv.EnvironmentUnavailable, match="a different card or role already owns"):
        scv.issue(board, tid, recipe)
    assert kb.list_runs(board, tid) == []


@pytest.mark.parametrize("contents", ["", "require('node:test'); require('node:assert/strict');\n",
                                    "require('node:test').describe('no cases', () => {});\n"],
                         ids=["empty", "imports-only", "empty-suite"])
def test_node_file_without_cases_never_starts(board, prepared, contents):
    from hermes_cli import kanban_scv_environment as scv

    recipe, _, _, test, _, _, fix, *_ = prepared
    fix()
    test.write_text(contents)
    tid = kb.create_task(board, title="No test case", assignee="scv-coder")
    try:
        passed = scv.issue(board, tid, recipe)
    except scv.EnvironmentUnavailable as exc:
        assert "no complete passing Node cases" in str(exc)
    else:
        pytest.fail(f"Node harness credited the file itself as {passed} passing test(s)")
    calls = []
    dispatch.dispatch_once(board, spawn_fn=lambda task, *_args, **_kw: calls.append(task.id))
    assert tid not in calls and not kb.list_runs(board, tid)
    assert not any(event.kind == "scv_environment_proved" for event in kb.list_events(board, tid))


def _completed_parent(board, title, role, verdict, created_at):
    tid = kb.create_task(board, title=title, assignee=role)
    with kb.write_txn(board):
        board.execute("UPDATE tasks SET created_at = ? WHERE id = ?", (created_at, tid))
    assert kb.complete_task(board, tid, summary=verdict)
    return tid


@pytest.mark.parametrize("resolution", ["blocked", "decision"])
def test_delivery_can_handle_a_terminal_verdict_without_a_candidate(board, prepared, resolution):
    from hermes_cli import kanban_scv_environment as scv

    recipe, _, _, _, _, artifact, fix, *_ = prepared
    fix()
    artifact.unlink()
    recipe.pop("inputs")
    code = _completed_parent(board, "Code", "scv-coder", "BLOQUEADO: no candidate", 100)
    decision = _completed_parent(board, "Decision", "kipp", "SEM CONSERTO: no change", 200)
    parents = [code, decision] if resolution == "decision" else [code]
    tid = kb.create_task(board, title="Delivery", assignee="scv-aprovador", parents=parents,
                         idempotency_key="terran:administrative")
    assert kb.claim_task(board, tid) is None and kb.list_runs(board, tid) == []
    try:
        passed = scv.issue(board, tid, recipe)
    except scv.EnvironmentUnavailable as exc:
        pytest.fail(f"Administrative delivery cannot prove its own environment without a candidate: {exc}")
    assert passed == 1
    _finish_preparation(board, tid)
    dispatch.dispatch_once(board, spawn_fn=lambda *args, **kw: None)
    live = kb.get_task(board, tid)
    assert live and live.status == "running"
    assert not kb.complete_task(board, tid, summary="Aprovado: no proof of a candidate",
                                expected_run_id=live.current_run_id)
    if resolution == "decision":
        assert kb.complete_task(board, tid, summary="SEM CONSERTO: no candidate", expected_run_id=live.current_run_id)
    else:
        retry = kb.create_task(board, title="Next code attempt", assignee="scv-coder", created_by="scv-aprovador")
        kb.link_tasks(board, retry, tid, expected_child_run_id=live.current_run_id)
        assert kb.block_task(board, tid, kind="dependency", reason="Technical retry", expected_run_id=live.current_run_id)
        assert kb.unsatisfied_parents(board, tid) == [(retry, "ready")]
        assert kb.claim_task(board, retry) is None and kb.list_runs(board, retry) == []
    assert not artifact.exists()


def test_technical_delivery_cannot_reuse_an_old_stop_decision_as_an_admin_path(board, prepared):
    from hermes_cli import kanban_scv_environment as scv

    recipe, _, _, _, _, _, fix, *_ = prepared
    fix()
    code = _completed_parent(board, "Reviewed candidate", "scv-revisor", "Revisado: fixture candidate", 200)
    stale_decision = _completed_parent(board, "Old decision", "case", "SEM CONSERTO: superseded", 100)
    tid = kb.create_task(board, title="SEM CONSERTO: fake in title", assignee="scv-aprovador", body="BLOQUEADO: fake",
                         parents=[code, stale_decision], idempotency_key="terran:technical")
    with pytest.raises(scv.EnvironmentUnavailable, match="pinned candidate"):
        scv.issue(board, tid, {k: v for k, v in recipe.items() if k != "inputs"})
    assert kb.claim_task(board, tid) is None and kb.list_runs(board, tid) == []
    assert scv.issue(board, tid, recipe) == 1


@pytest.mark.parametrize("resume", ["dispatch", "direct-claim"])
def test_delivery_environment_recovery_preserves_decisions_and_turn_count(board, prepared, resume):
    from hermes_cli import kanban_scv_environment as scv

    recipe, source, _, test, _, _, fix, *_ = prepared
    fix()
    old = _completed_parent(board, "First code", "scv-coder", "BLOQUEADO: technical", 100)
    decision = _completed_parent(board, "Decision", "case", "NOVA TENTATIVA: keep going", 200)
    returned = _completed_parent(board, "Volta 2", "scv-revisor", "REPROVADO: technical", 300)
    reviewed = _completed_parent(board, "Volta 3", "scv-revisor", "Revisado: fixture candidate", 400)
    tid = kb.create_task(board, title="Delivery", assignee="scv-aprovador", idempotency_key="terran:with-turns",
                         parents=[old, decision, returned, reviewed])

    def counts():
        parents = [p for pid in kb.parent_ids(board, tid) if (p := kb.get_task(board, pid)) is not None]
        decisions = [p for p in parents if p.assignee in ("case", "kipp")]
        code = [p for p in parents if p.assignee in ("scv-coder", "scv-revisor")]
        last_decision = max(decisions, key=lambda p: p.created_at or 0)
        since_decision = sum((p.created_at or 0) > (last_decision.created_at or 0) for p in code)
        return last_decision.id, len(decisions), len(code), since_decision

    before = counts()
    assert before == (decision, 1, 3, 2)
    assert scv.issue(board, tid, recipe) == 1
    starts = []

    def start(task, *_args, **_kwargs):
        if task.id == tid:
            starts.append(task.current_run_id)

    dispatch.dispatch_once(board, spawn_fn=start)
    assert len(starts) == 1
    assert kb.block_task(board, tid, kind=scv.BLOCK_KIND, reason="fixture environment lost", expected_run_id=starts[0])
    prep = scv.preparation_id(board, tid)
    assert [p for p, _ in kb.unsatisfied_parents(board, tid)] == [prep]
    test.write_text(test.read_text() + "\n// environment repaired\n")
    assert scv.issue(board, tid, recipe) == 1
    assert _finish_preparation(board, tid) == prep
    assert prep in kb.parent_ids(board, tid)

    def assert_delivery_context():
        assert set(kb.parent_ids(board, tid)) == {old, decision, returned, reviewed}
        assert counts() == before
        context = kb.build_worker_context(board, tid)
        assert "NOVA TENTATIVA: keep going" in context
        assert "Fixture preparation completed" not in context
        prep_card = kb.get_task(board, prep)
        assert prep_card is not None and prep_card.status == "done"
        assert any(event.kind == "dependency_wait" and (event.payload or {}).get("parent") == prep
                   for event in kb.list_events(board, tid))

    if resume == "direct-claim":
        claimed = kb.claim_task(board, tid)
        assert claimed is not None
        assert len(starts) == 1  # The resumed Approver has not reached spawn.
        assert_delivery_context()
        assert scv.spawn(board, claimed, str(source), lambda: start(claimed)) == (True, None)
    else:
        dispatch.dispatch_once(board, spawn_fn=start)
    assert len(starts) == 2 and starts[0] != starts[1]
    assert_delivery_context()
    assert {r.id: r.outcome for r in kb.list_runs(board, tid)} == {starts[0]: "dependency_wait", starts[1]: None}


@pytest.fixture
def sandbox_tree(tmp_path):
    """Real macOS sandbox over a disposable tree: <top>/a/{package.json,other/...,src,tmp}."""
    top = (tmp_path / "top").resolve()
    area = top / "a"
    for d in ("src", "tmp", "other", "sibling"):
        (area / d).mkdir(parents=True)
    (area / "package.json").write_text('{"secret": "ancestor-content"}')
    (area / "other" / "package.json").write_text('{"secret": "other-content"}')
    (area / "other" / "notes.txt").write_text("outside the inputs")
    (area / "src" / "inside.txt").write_text("an input")
    (top / "package.json").write_text('{"secret": "top-content"}')
    # Existing files make EPERM observable (a missing path answers ENOENT before any policy check).
    for name in ("package.json", "tsconfig.json", "pnpm-workspace.yaml", ".npmrc"):
        (area / "sibling" / name).write_text("{}")
    for name in ("tsconfig.json", "pnpm-workspace.yaml", ".npmrc"):
        (area / name).write_text("{}")
    read = (area / "src",)
    temp = area / "tmp"
    return area, top, read, temp


def _sandboxed(policy, *argv):
    from hermes_cli import kanban_scv_environment as scv

    return subprocess.run([str(scv.SANDBOX), "-p", policy, *argv], capture_output=True, text=True, timeout=30, check=False)


@pytest.mark.platforms("macos")
def test_sandbox_lets_tools_stat_but_never_read_ancestor_package_json(sandbox_tree):
    from hermes_cli import kanban_scv_environment as scv

    area, top, read, temp = sandbox_tree
    policy = scv._policy(read, temp)
    for manifest in (area / "package.json", top / "package.json"):
        stat = _sandboxed(policy, "/usr/bin/stat", str(manifest))
        assert stat.returncode == 0, stat.stderr  # Vite/Vitest probe for it by stat
        cat = _sandboxed(policy, "/bin/cat", str(manifest))
        assert cat.returncode != 0 and "ancestor-content" not in cat.stdout and "top-content" not in cat.stdout
        assert "not permitted" in cat.stderr
    # An ancestor with no package.json answers ENOENT, not EPERM.
    missing = _sandboxed(policy, "/usr/bin/stat", str(area.parent.parent / "package.json"))
    assert missing.returncode != 0 and "No such file" in missing.stderr
    assert "not permitted" not in missing.stderr


@pytest.mark.platforms("macos")
def test_sandbox_still_refuses_metadata_outside_ancestors_and_other_names(sandbox_tree):
    from hermes_cli import kanban_scv_environment as scv

    area, _top, read, temp = sandbox_tree
    policy = scv._policy(read, temp)
    for target in (area / "other" / "package.json",       # not an ancestor of any input or of the temp dir
                   area / "sibling" / "package.json",
                   area / "tsconfig.json", area / "pnpm-workspace.yaml", area / ".npmrc",  # not requested
                   area / "other" / "notes.txt"):
        result = _sandboxed(policy, "/usr/bin/stat", str(target))
        assert result.returncode != 0 and "not permitted" in result.stderr, target


@pytest.mark.platforms("macos")
def test_sandbox_keeps_content_write_and_network_closed(sandbox_tree):
    import socket

    from hermes_cli import kanban_scv_environment as scv

    area, _top, read, temp = sandbox_tree
    policy = scv._policy(read, temp)
    # Reads: the inputs yes, everything else no.
    assert _sandboxed(policy, "/bin/cat", str(area / "src" / "inside.txt")).stdout == "an input"
    for target in (area / "other" / "notes.txt", area / "other" / "package.json"):
        blocked = _sandboxed(policy, "/bin/cat", str(target))
        assert blocked.returncode != 0 and "not permitted" in blocked.stderr
    # Writes: only the temp dir.
    assert _sandboxed(policy, "/usr/bin/touch", str(temp / "ok")).returncode == 0 and (temp / "ok").exists()
    for target in (area / "other" / "w", area / "src" / "w", area / "package.json.bak", area / "other" / "package.json"):
        refused = _sandboxed(policy, "/usr/bin/touch", str(target))
        assert refused.returncode != 0 and "not permitted" in refused.stderr, target
    assert not (area / "other" / "w").exists()
    # Network: control run reaches a local listener, the sandboxed one does not.
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen(4)
        url = f"http://127.0.0.1:{server.getsockname()[1]}/"
        server.settimeout(5)
        control = subprocess.Popen(["/usr/bin/curl", "-s", "-m", "3", url], stdout=subprocess.DEVNULL)
        server.accept()[0].close()
        control.wait(timeout=10)
        server.settimeout(1)
        denied = _sandboxed(policy, "/usr/bin/curl", "-sS", "-m", "3", url)
        with pytest.raises(socket.timeout):
            server.accept()
    assert denied.returncode != 0


@pytest.mark.platforms("macos")
def test_sandbox_runs_a_runtime_reached_by_links_without_opening_their_siblings(tmp_path):
    from hermes_cli import kanban_scv_environment as scv

    top = (tmp_path / "top").resolve()
    real, venv, src, temp = (top / "uv" / "cpython-3.14.7", top / "venv", top / "src", top / "tmp")
    for d in (real / "bin", venv / "bin", src, temp, top / "uv" / "cpython-3.13.1"):
        d.mkdir(parents=True)
    tool = real / "bin" / "python3.14"
    tool.write_text("#!/usr/bin/env bash\necho ran\n")
    tool.chmod(0o755)
    (top / "uv" / "cpython-3.14").symlink_to(real)  # the link lives in the uv root, outside the proven inputs
    (top / "uv" / "cpython-3.13.1" / "secret.txt").write_text("sibling-content")
    launcher = venv / "bin" / "python"
    launcher.symlink_to(top / "uv" / "cpython-3.14" / "bin" / "python3.14")
    read = (src, venv, real)

    refused = _sandboxed(scv._policy(read, temp), str(launcher))
    assert refused.returncode != 0 and "not permitted" in refused.stderr  # the defect: exec denied through the link

    policy = scv._policy(read, temp, launcher)
    ran = _sandboxed(policy, str(launcher))
    assert ran.returncode == 0 and ran.stdout == "ran\n", ran.stderr
    for target in (top / "uv" / "cpython-3.13.1" / "secret.txt", top / "uv" / "cpython-3.14" / "lib"):
        blocked = _sandboxed(policy, "/bin/cat", str(target))
        assert blocked.returncode != 0 and "sibling-content" not in blocked.stdout, target
    assert "not permitted" in _sandboxed(policy, "/bin/cat", str(top / "uv" / "cpython-3.13.1" / "secret.txt")).stderr


def test_probe_env_keeps_tmpdir_outside_hermes_home_so_the_main_conftest_keeps_it(tmp_path):
    from hermes_cli import kanban_scv_environment as scv

    repo = Path(scv.__file__).resolve().parents[1]
    env = scv._probe_env(tmp_path)
    tmp, home = Path(env["TMPDIR"]), Path(env["HERMES_HOME"])
    assert tmp.is_dir() and home.is_dir() and not tmp.is_relative_to(home) and not home.is_relative_to(tmp)
    assert all(Path(env[k]).is_relative_to(tmp_path) for k in ("HOME", "TMPDIR", "HERMES_HOME", "XDG_CACHE_HOME"))
    # Import the real conftest of the main under this env: its tempfile root must still be the probe's TMPDIR.
    import sys

    code = ("import sys, tempfile; sys.path.insert(0, sys.argv[1]); import tests.conftest; "
            "print(tempfile.gettempdir())")
    child_env = {**os.environ, **env, "PYTHONDONTWRITEBYTECODE": "1"}
    child_env.pop("HERMES_SCRATCH_DIR", None)
    result = subprocess.run([sys.executable, "-I", "-c", code, str(repo)], env=child_env, cwd=repo,
                            capture_output=True, text=True, timeout=120, check=False)
    assert result.returncode == 0, result.stderr[-800:]
    assert Path(result.stdout.strip().splitlines()[-1]).resolve() == tmp.resolve()


@pytest.mark.platforms("macos")
def test_pytest_runs_from_the_writable_temporary_so_a_conftest_may_create_its_cache(tmp_path):
    """A conftest that writes under Path.cwd() (tests/gateway: `.pytest-cache`) must not hit the read-only source."""
    from hermes_cli import kanban_scv_environment as scv

    top = tmp_path.resolve()
    src, tools = top / "src", top / "tools"
    for d in (src, tools):
        d.mkdir()
    (src / "marker.txt").write_text("source")
    # Stands in for the generation's python: answers the runtime probe, then behaves like a gateway conftest.
    runtime = tools / "python"
    runtime.write_text(
        "#!/usr/bin/env bash\n"
        "if [ \"$1\" = -p ]; then echo '[\"1\",\"2\",\"arm64\"]'; exit 0; fi\n"
        "mkdir -p \"$PWD/.pytest-cache\" || exit 3\n"
        "[ \"$PYTHONPATH\" = \"$SRC\" ] || exit 4\n"
        "for a in \"$@\"; do case \"$a\" in --junit-xml=*) out=${a#--junit-xml=};; esac; done\n"
        "echo '<testsuite><testcase name=\"t\"/></testsuite>' > \"$out\"\n")
    runtime.chmod(0o755)
    argv = [str(runtime), "--junit-xml=/PROBE-TMP/result.xml"]
    prepared = (src, (src, tools), runtime, argv, "xml", ["1", "2", "arm64"], None)

    seen = {}
    real_run = scv._run_one

    def run_with_src(policy, argv, cwd, env, output):
        seen["cwd"] = cwd
        return real_run(policy, argv, cwd, {**env, "SRC": str(src)}, output)

    scv._run_one, restore = run_with_src, scv._run_one
    try:
        assert scv._probe(prepared) == 1
    finally:
        scv._run_one = restore
    assert Path(seen["cwd"]).resolve() != src and Path(seen["cwd"]).name.startswith("scv-probe-")
    assert sorted(p.name for p in src.iterdir()) == ["marker.txt"]  # the source was never written
