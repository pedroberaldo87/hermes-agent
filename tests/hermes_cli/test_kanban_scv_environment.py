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
    fake.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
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
