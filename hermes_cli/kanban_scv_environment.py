"""Local Terran Factory admission. Card text is never a recipe or a verdict."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import re
import sqlite3
import stat
import subprocess
import tempfile
import tomllib
from contextlib import contextmanager
from pathlib import Path

from hermes_cli import kanban_db as kb

ROLES = frozenset({"scv-coder", "scv-revisor", "scv-aprovador"})
BLOCK_KIND = "scv_environment"
_PREPARATION = "COALESCE(p.created_by = 'scv-environment' AND p.idempotency_key LIKE 'scv-environment:%', 0)"
SANDBOX = Path("/usr/bin/sandbox-exec")
GIT = "/usr/bin/git"
_OID = re.compile(r"[0-9a-f]{40}")
_ENV = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "PYTHONNOUSERSITE": "1"}
# Node's aggregate (including TAP totals) counts a successful empty file as one test.
# Only a child that actually ran node:test sends its own file-scoped summary.
_NODE_REPORTER = """
const { run } = require('node:test');
const file = process.argv[2];
(async () => {
  let selected, total;
  for await (const { type, data } of run({ files: [file], isolation: 'process', execArgv: [] })) {
    if (type !== 'test:summary') continue;
    if (data.file === file) selected = data;
    if (!data.file) total = data;
  }
  console.log(JSON.stringify({ selected, total }));
})().catch(() => { process.exitCode = 1; });
"""


class EnvironmentUnavailable(ValueError):
    pass


class AdmissionLost(RuntimeError):
    """The worker was not launched; the claim is gone or waiting on preparation."""


def _require(ok, message):
    if not ok:
        raise EnvironmentUnavailable(message)


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


@contextmanager
def _regular_binary(path):
    nofollow, nonblock = getattr(os, "O_NOFOLLOW", None), getattr(os, "O_NONBLOCK", None)
    if nofollow is None or nonblock is None:
        raise EnvironmentUnavailable("non-following, nonblocking input opens are unavailable")
    fd = os.open(path, os.O_RDONLY | nofollow | nonblock)
    with open(fd, "rb") as stream:
        _require(stat.S_ISREG(os.fstat(stream.fileno()).st_mode), "expected a regular input file")
        yield stream


def _file(path):
    with _regular_binary(path) as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _path(value):
    path = Path(value)
    _require(path.is_absolute() and path == path.resolve(strict=True), "noncanonical input path")
    return path


def _relative(value):
    path = Path(value)
    _require(not path.is_absolute() and ".." not in path.parts, "invalid relative input")
    return path


def _identity(path):
    s = path.lstat()
    return (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_gid, s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def _inventory(root, allowed_roots, *, source=False):
    """Hash real bytes, paths, modes and link targets; attest local filesystem identity separately."""
    content = hashlib.sha256()
    local = hashlib.sha256()

    def walk(path, rel):
        before = _identity(path)
        mode = before[2]
        if stat.S_ISLNK(mode):
            target = path.resolve(strict=True)
            _require(any(target.is_relative_to(r) for r in allowed_roots), "link escapes attested inputs")
            _require(not source or not target.is_relative_to(root / ".git"), "link enters unmeasured Git metadata")
            value = os.readlink(path)
        elif stat.S_ISREG(mode):
            value = _file(path)
        elif stat.S_ISDIR(mode):
            value = None
            for child in sorted(path.iterdir()):
                if not (source and path == root and child.name == ".git"):
                    walk(child, rel / child.name)
        else:
            raise EnvironmentUnavailable("unsupported filesystem entry")
        _require(before == _identity(path), "input changed while measuring")
        content.update(json.dumps((str(rel), mode, value)).encode() + b"\n")
        local.update(json.dumps((str(rel), before)).encode() + b"\n")

    walk(root, Path("."))
    return content.hexdigest(), local.hexdigest()


def _git(source, *args):
    env = {**_ENV, "HOME": "/var/empty", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
           "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_REPLACE_OBJECTS": "1", "GIT_NO_LAZY_FETCH": "1",
           "GIT_TERMINAL_PROMPT": "0"}
    return subprocess.check_output([GIT, "-C", str(source), *args], env=env, stderr=subprocess.PIPE,
                                   text=True, timeout=10).strip()


def _load(path):
    return json.loads(path.read_bytes())


def _js_packages(source, workdir, lock, origin, roots):
    """Verify direct packages against both the lock importer and real Node resolution roots."""
    from ruamel.yaml import YAML

    manifest = _load(workdir / "package.json")
    declared = {}
    for kind in ("dependencies", "devDependencies", "optionalDependencies"):
        declared.update(manifest.get(kind, {}))
    importer = YAML(typ="safe").load(lock.read_text(encoding="utf-8-sig"))["importers"][workdir.relative_to(source).as_posix()]
    locked = {}
    for kind in ("dependencies", "devDependencies", "optionalDependencies"):
        locked.update(importer.get(kind, {}))
    packages = origin["packages"]
    _require(bool(packages), "no locked dependencies selected for the probe")
    resolved = {}
    for name, version in packages.items():
        _require(re.fullmatch(r"(?:@[a-z0-9._-]+/)?[a-z0-9._-]+", name) and name not in {".", ".."},
                 "invalid package name")
        entry = locked.get(name, {})
        _require(entry.get("specifier") == declared.get(name) and name in declared
                 and entry.get("version", "").split("(", 1)[0] == version,
                 f"{name}: recipe does not match manifest and lock")
        for parent in (workdir, *workdir.parents):
            package = parent / "node_modules" / name / "package.json"
            if package.exists():
                path = package.resolve(strict=True)
                _require(any(path.is_relative_to(r) for r in roots), "unattested package resolution")
                meta = _load(path)
                _require(meta.get("name") == name and meta.get("version") == version,
                         f"{name}: installed version does not match lock")
                resolved[name] = path.parent
                break
            if parent == source:
                raise EnvironmentUnavailable(f"{name}: absent from the installed generation")
    return resolved


def _python_packages(lock, origin):
    versions = {}
    for item in tomllib.loads(lock.read_text(encoding="utf-8-sig"))["package"]:
        versions.setdefault(item["name"], set()).add(item["version"])
    packages = origin["packages"]
    _require("pytest" in packages and all(v in versions.get(n, ()) for n, v in packages.items()),
             "Python probe dependencies must match uv.lock")
    return packages


def _symlinks(path):
    """Every symlink node met while resolving `path`, in order: the launcher itself and each linked directory."""
    found, pending = [], [Path(os.path.normpath(path))]
    while pending and len(found) < 40:
        current = pending.pop()
        walked = Path(current.anchor)
        for index, part in enumerate(current.parts[1:], 1):
            walked = walked / part
            if walked.is_symlink():
                found.append(walked)
                target = Path(os.readlink(walked))
                pending.append(Path(os.path.normpath((walked.parent / target).joinpath(*current.parts[index + 1:]))))
                break
    return tuple(dict.fromkeys(found))


def _policy(read, temp, runtime=None):
    def subpaths(paths):
        return " ".join(f"(subpath {json.dumps(str(p), ensure_ascii=False)})" for p in paths)

    # Refuse everything outside the explicit inputs plus macOS system libraries/tools.
    system = ("/System", "/usr/lib", "/usr/bin", "/bin", "/Library/Apple/System", "/private/var/db/dyld")
    # A runtime reached through links (venv/bin/python -> uv/cpython-3.14 -> cpython-3.14.7) must be able to read the
    # link nodes themselves, one literal each; the targets are already inside `read`, so no subtree is opened.
    links = tuple(l for l in (_symlinks(runtime) if runtime else ()) if not any(l.is_relative_to(r) for r in read))
    ancestors = sorted({p for r in (*read, temp, *links) for p in r.parents})
    link_literals = " ".join(f"(literal {json.dumps(str(l), ensure_ascii=False)})" for l in links)
    traverse = " ".join(f"(literal {json.dumps(str(p), ensure_ascii=False)})" for p in ancestors)
    # Vite/Vitest climb the ancestors looking for package.json: stat only (never content), one literal per ancestor.
    traverse += " " + " ".join(
        f"(literal {json.dumps(str(p / 'package.json'), ensure_ascii=False)})" for p in ancestors)
    return ("(version 1) (allow default) (deny network*) (deny file-read*) "
            # libuv opens the root directory itself during Node bootstrap. Literal / does not grant any subtree.
            f"(allow file-read* {subpaths((*system, *read, temp))} (literal \"/\") (literal \"/dev/null\") {link_literals}) "
            f"(allow file-read-metadata {traverse}) "
            f"(deny file-read* {subpaths((read[0] / '.git',))}) "
            f"(deny file-write*) (allow file-write* {subpaths((temp,))})")


def _host_identity():
    uid, gid, groups = (getattr(os, name, None) for name in ("geteuid", "getegid", "getgroups"))
    if uid is None or gid is None or groups is None:
        raise EnvironmentUnavailable("effective POSIX identity is unavailable")
    return [platform.system(), platform.release(), platform.machine(), uid(), gid(), sorted(groups())]


def _snapshot(plan):
    """Recompute admission inputs without executing the candidate or its runtime."""
    host = _host_identity()
    source = _path(plan["source"])
    runtime = _path(Path(plan["runtime"]).resolve(strict=True))
    launch_runtime = Path(plan["runtime"])
    _require(launch_runtime.is_absolute() and launch_runtime.parent == launch_runtime.parent.resolve(),
             "noncanonical runtime launcher")
    _require(os.access(source, os.R_OK | os.W_OK | os.X_OK) and os.access(runtime, os.X_OK),
             "role cannot use its workspace or executable")
    _require(_OID.fullmatch(plan["base"]) and _git(source, "rev-parse", "--show-toplevel") == str(source),
             "the prepared source must be a worktree with an exact base")
    head, tree, base_tree = _git(source, "rev-parse", "HEAD", "HEAD^{tree}", plan["base"] + "^{tree}").splitlines()
    _require(_git(source, "merge-base", plan["base"], head) == plan["base"], "source is not based on the pinned commit")
    workdir = _path(source / _relative(plan["cwd"]))
    test = _path(workdir / _relative(plan["test"]))
    _require(test.is_file(), "test is not a file")
    origin_path = _path(plan["origin"])
    origin_hash = _file(origin_path)
    _require(origin_hash == plan["origin_sha256"], "preparation provenance changed")
    origin = _load(origin_path)
    _require(origin["schema"] == 1 and origin["target"] == [platform.system(), platform.machine()],
             "provenance target does not match this host")
    roots = tuple(_path(r) for r in origin["roots"])
    _require(all(r.is_dir() and not (r.is_relative_to(source) or source.is_relative_to(r)) for r in roots),
             "installed roots must be separate from source")
    _require(any(runtime.is_relative_to(r) for r in roots) and any(launch_runtime.is_relative_to(r) for r in roots),
             "runtime outside attested generation")
    board_home = kb.kanban_home().resolve()
    _require(not any(board_home.is_relative_to(r) for r in (source, *roots)), "input root includes the board home")
    _require(not source.is_relative_to(board_home), "source must be outside the Hermes board home")
    runner = plan["runner"]
    required = {"pyproject.toml", "uv.lock"} if runner == "pytest" else {
        "pnpm-lock.yaml", (workdir / "package.json").relative_to(source).as_posix(),
    }
    manifests = origin["manifests"]
    _require(required <= manifests.keys(),
             f"runner manifests not covered by provenance {origin_path.parent.name}: {sorted(required - manifests.keys())}")
    for rel, expected in manifests.items():
        p = _path(source / _relative(rel))
        _require(_file(p) == expected, "manifest differs from installed generation")
    inputs = {}
    for path, expected in plan.get("inputs", {}).items():
        p = _path(path)
        _require(p.is_file() and _file(p) == expected, "external candidate input changed")
        inputs[path] = (expected, _identity(p))
    installed = {}
    for root in roots:
        digest, local = _inventory(root, roots)
        _require(digest == origin["roots"][str(root)], "installed generation bytes or modes changed")
        installed[str(root)] = (digest, local)
    package_roots = {}
    if runner in {"node-test", "vitest"}:
        package_roots = _js_packages(source, workdir, source / "pnpm-lock.yaml", origin, roots)
    python_packages = _python_packages(source / "uv.lock", origin) if runner == "pytest" else None
    argv, report = _runner(runner, launch_runtime, test, package_roots, workdir)
    read = (source, *roots)
    policy = _policy(read, Path("/PROBE-TMP"), launch_runtime)
    fingerprint = _digest({
        "plan": plan, "origin": [origin_hash, _identity(origin_path)], "source": _inventory(source, read, source=True),
        "head": head, "tree": tree, "base_tree": base_tree, "installed": installed,
        "runtime": [str(runtime), _identity(launch_runtime), _identity(runtime), origin["runtime"]],
        "host": host,
        "argv": argv, "inputs": inputs, "sandbox": [policy, _identity(SANDBOX), _file(SANDBOX)],
        "implementation": _file(Path(__file__)),
    })
    return fingerprint, (workdir, read, launch_runtime, argv, report, origin["runtime"], python_packages)


def _runner(runner, executable, test, packages, cwd):
    # Only fixed argv shapes. No addopts from the card, shell, package scripts, npx, pnpm or uv.
    if runner == "pytest":
        _require(test.suffix == ".py" and test.name.startswith("test_"), "not a pytest file")
        return [str(executable), "-B", "-m", "pytest", "-q", "-p", "no:cacheprovider", str(test),
                "--basetemp=/PROBE-TMP/pytest", "--junit-xml=/PROBE-TMP/result.xml", "--log-file=/PROBE-TMP/pytest.log"], "xml"
    if runner == "node-test":
        _require(test.suffix in {".js", ".mjs", ".cjs"} and ".test." in test.name, "not a Node test file")
        name = test.relative_to(cwd).as_posix()
        _require(not any(c in name for c in "*?[]"), "Node test path must not be a glob")
        return [str(executable), "/PROBE-TMP/node-reporter.cjs", str(test)], "node"
    if runner == "vitest":
        _require(test.suffix in {".ts", ".tsx", ".js", ".jsx", ".mjs"} and re.search(r"\.(test|spec)\.", test.name),
                 "not a Vitest file")
        _require("vitest" in packages, "Vitest not covered by locked dependency proof")
        entry = _path(packages["vitest"] / "vitest.mjs")
        return [str(executable), str(entry), "run", "--configLoader=runner", "--maxWorkers=1", "--no-file-parallelism",
                "--reporter=json", "--outputFile=/PROBE-TMP/result.json", str(test)], "json"
    raise EnvironmentUnavailable("unsupported runner")


def _sandbox_command(policy, argv):
    _require(platform.system() == "Darwin", "no supported isolation backend on this platform")
    return [str(SANDBOX), "-p", policy, *argv]


def _run_one(policy, argv, cwd, env, output):
    with output.open("wb") as log, open(os.devnull, "rb") as devnull:
        ret = subprocess.run(_sandbox_command(policy, argv), cwd=cwd, env=env, stdin=devnull,
                             stdout=log, stderr=subprocess.STDOUT, timeout=90, check=False)
    _require(ret.returncode == 0, f"isolated runtime or test exited {ret.returncode}")
    _require(output.stat().st_size <= 4_000_000, "isolated output too large")


def _pytest_cases(path):
    try:
        from defusedxml import ElementTree as safe_xml
        from defusedxml.common import DefusedXmlException
    except ImportError as exc:
        raise EnvironmentUnavailable("defusedxml is required to verify a pytest report") from exc

    limit = 4_000_000
    with _regular_binary(path) as stream:
        data = stream.read(limit + 1)
    _require(len(data) <= limit, "isolated pytest report too large")
    try:
        root = safe_xml.fromstring(data, forbid_dtd=True, forbid_entities=True, forbid_external=True)
    except (safe_xml.ParseError, DefusedXmlException) as exc:
        raise EnvironmentUnavailable("invalid pytest XML report") from exc
    cases = list(root.iter("testcase"))
    _require(cases and all(not list(c.iterfind("failure")) and not list(c.iterfind("error"))
                           and not list(c.iterfind("skipped")) for c in cases), "no complete passing pytest cases")
    return len(cases)


def _cases(report, temp, argv):
    if report == "xml":
        return _pytest_cases(temp / "result.xml")
    if report == "node":
        data = _load(temp / "test.log")
        selected, total = data.get("selected", {}), data.get("total", {})
        count = selected.get("counts", {}).get("passed", 0)
        _require(count > 0 and selected.get("file") == argv[-1] and all(
            s.get("success") is True and s["counts"]["tests"] == s["counts"]["passed"] == count
            and all(s["counts"].get(k) == 0 for k in ("failed", "cancelled", "skipped", "todo"))
            for s in (selected, total)
        ), "no complete passing Node cases")
        return count
    data = _load(temp / "result.json")
    count = data["numPassedTests"]
    _require(data["success"] is True and count > 0 and data["numTotalTests"] == count
             and [x["name"] for x in data["testResults"]] == [argv[-1]], "no complete passing cases from the selected Vitest file")
    return count


def _probe_env(temp):
    # TMPDIR and HERMES_HOME are siblings: the main's tests/conftest.py deletes a TMPDIR that sits inside HERMES_HOME.
    tmp, home = temp / "tmp", temp / "hermes-home"
    tmp.mkdir()
    home.mkdir()
    return {**_ENV, **dict.fromkeys(("HOME", "XDG_CACHE_HOME", "PYTHONPYCACHEPREFIX"), str(temp)),
            "TMPDIR": str(tmp), "HERMES_HOME": str(home)}


def _probe(prepared):
    cwd, read, runtime, argv, report, expected_runtime, python_packages = prepared
    with tempfile.TemporaryDirectory(prefix="scv-probe-") as name:
        temp = Path(name).resolve()
        _require(not any(temp.is_relative_to(r) for r in read), "probe temporary directory overlaps proven inputs")
        env = _probe_env(temp)
        policy = _policy(read, temp, runtime)
        runtime_args = (['-IB', '-c', 'import importlib.metadata as m,json,platform,re,sysconfig; '
                         'print(json.dumps([[platform.python_version(),sysconfig.get_config_var("SOABI"),platform.machine()], '
                         '{re.sub(r"[-_.]+","-",d.name.lower()): d.version for d in m.distributions()}]))']
                        if python_packages is not None else
                        ['-p', 'JSON.stringify([process.versions.node,process.versions.modules,process.arch])'])
        _run_one(policy, [str(runtime), *runtime_args], cwd, env, temp / "runtime.log")
        runtime_info = _load(temp / "runtime.log")
        if python_packages is not None:
            runtime_info, installed = runtime_info
            _require(installed == python_packages, "Python resolved a different package inventory")
        _require(runtime_info == expected_runtime, "runtime version, ABI or architecture does not match provenance")
        if report == "node":
            (temp / "node-reporter.cjs").write_text(_NODE_REPORTER, encoding="utf-8")
        test_cwd = cwd
        if report == "xml":
            # Some conftests write under Path.cwd() (tests/gateway: `.pytest-cache`), and the source is read-only in
            # the sandbox. Run pytest from the writable temporary and keep the source importable via PYTHONPATH,
            # which is what `-m` gives through cwd; the source itself stays unwritable.
            test_cwd, env = temp, {**env, "PYTHONPATH": str(cwd)}
        _run_one(policy, [s.replace("/PROBE-TMP/", str(temp) + "/")
                          if s.startswith("--") or s == "/PROBE-TMP/node-reporter.cjs" else s for s in argv],
                 test_cwd, env, temp / "test.log")
        return _cases(report, temp, argv)


# Persisted board state is separate from free-text comments, completion/run metadata and attachments.
# `prep_id` is cleared only upon admission (not merely a green probe or marking preparation done).
def _row(conn, task_id):
    return conn.execute("SELECT * FROM scv_environments WHERE task_id = ?", (task_id,)).fetchone()


def _task_row(conn, task_id):
    return conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()


def _pipeline_parents(conn, task_id):
    return conn.execute(
        "SELECT p.id, p.status, p.assignee, p.created_at, p.completed_at, "
        "r.id AS run_id, r.profile, COALESCE(r.summary, p.result, '') AS verdict "
        "FROM task_links l JOIN tasks p ON p.id = l.parent_id "
        "LEFT JOIN task_runs r ON r.id = (SELECT id FROM task_runs WHERE task_id = p.id "
        "AND outcome = 'completed' ORDER BY id DESC LIMIT 1) "
        f"WHERE l.child_id = ? AND NOT {_PREPARATION} ORDER BY p.created_at DESC, p.rowid DESC", (task_id,),
    ).fetchall()


def _delivery(task):
    return task["assignee"] == "scv-aprovador" and (task["idempotency_key"] or "").startswith("terran:")


def _administrative(task, parents):
    if not _delivery(task):
        return False
    code = next((p for p in parents if p["assignee"] in {"scv-coder", "scv-revisor"}), None)
    decision = next((p for p in parents if p["assignee"] in {"case", "kipp"}), None)
    if decision and (not code or decision["created_at"] > code["created_at"]):
        if (decision["status"] == "done" and decision["profile"] == decision["assignee"]
                and decision["verdict"].startswith(("SEM CONSERTO:", "NOVA TENTATIVA:", "BLOQUEADO:"))):
            return True
    return bool(code and code["status"] == "done" and code["profile"] == code["assignee"]
                and (code["verdict"].startswith("BLOQUEADO:")
                     or (code["profile"] == "scv-revisor" and code["verdict"].startswith("REPROVADO:"))))


def _binding(conn, task, lane, *, parents=None):
    if parents is None:
        parents = _pipeline_parents(conn, task["id"])
    return _digest([lane, *(task[k] for k in ("id", "assignee", "title", "body", "tenant", "project_id", "current_step_key",
                                            "idempotency_key")),
                    [tuple(p) for p in parents]])


_EVIDENCE_ERRORS = (EnvironmentUnavailable, OSError, ValueError, KeyError, TypeError, RuntimeError,
                    subprocess.SubprocessError)


def issue(conn: sqlite3.Connection, task_id: str, plan: dict, *, issuer=None) -> int:
    """CASE operator entry point: execute, then publish a single consumable proof."""
    kb._assert_not_delegated_child_mutation()
    task = _task_row(conn, task_id)
    _require(task is not None and task["assignee"] in ROLES and task["status"] in {"ready", "review", "todo"},
             "not a pending SCV stage")
    parents = _pipeline_parents(conn, task_id)
    administrative = _administrative(task, parents)
    _require(task["assignee"] == "scv-coder" or administrative or plan.get("inputs"),
             "technical peer stages require a pinned candidate artifact")
    lane = kb._resume_status_from_events(conn, task_id) if task["status"] == "todo" else task["status"]
    key = _binding(conn, task, lane, parents=parents)
    previous = _row(conn, task_id)
    preparation = previous["prep_id"] if previous else None

    def verify_issuer():
        if issuer is not None:
            own_task, own_run, lock = issuer
            card = _task_row(conn, own_task)
            _require(preparation == own_task and card and card["assignee"] == "case" and card["status"] == "running"
                     and card["current_run_id"] == own_run and card["claim_lock"] == lock,
                     "CASE worker does not own the current preparation")

    try:
        verify_issuer()
        first, prepared = _snapshot(plan)
        _require(not previous or previous["refused"] != _digest([key, first]),
                 "unchanged environment since this stage reported loss")
        passed = _probe(prepared)
        _require(passed > 0, "test did not execute a passing case")
        with kb.write_txn(conn):
            verify_issuer()
            live = _task_row(conn, task_id)
            state = _row(conn, task_id)
            _require(live is not None and live["status"] == task["status"] and _binding(conn, live, lane) == key
                     and (tuple(state) if state else None) == (tuple(previous) if previous else None),
                     "task or episode changed during preparation")
            _require(_snapshot(plan)[0] == first, "environment changed while testing")
            occupied = conn.execute("SELECT 1 FROM tasks WHERE id != ? AND workspace_path = ? "
                                    "AND status NOT IN ('done', 'archived')", (task_id, plan["source"])).fetchone()
            _require(not occupied, "workspace belongs to another active card")
            area = conn.execute("SELECT task_id, role FROM scv_environment_areas WHERE source = ?",
                                (plan["source"],)).fetchone()
            _require(not area or tuple(area) == (task_id, task["assignee"]),
                     "a different card or role already owns this proven area")
            conn.execute("INSERT OR IGNORE INTO scv_environment_areas(source, task_id, role) VALUES (?, ?, ?)",
                         (plan["source"], task_id, task["assignee"]))
            proof = json.dumps({"plan": plan, "snapshot": first, "binding": key, "passed": passed,
                                "administrative": administrative})
            conn.execute("INSERT INTO scv_environments(task_id, prep_id, proof) VALUES (?, ?, ?) "
                         "ON CONFLICT(task_id) DO UPDATE SET proof = excluded.proof, consumed_run = NULL, "
                         "refused = NULL, launched = 0",
                         (task_id, preparation, proof))
            # A proven work area is persistent; never let scratch completion clean it up.
            conn.execute("UPDATE tasks SET workspace_kind = 'dir', workspace_path = ? WHERE id = ?",
                         (plan["source"], task_id))
            kb._append_event(conn, task_id, "scv_environment_proved", {"cases": passed, "preparation": preparation,
                             "administrative": administrative})
    except EnvironmentUnavailable:
        raise
    except _EVIDENCE_ERRORS as exc:
        raise EnvironmentUnavailable(f"cannot prove SCV environment ({type(exc).__name__})") from exc
    return passed


def _proof(conn, task, lane, state):
    if not state or not state["proof"]:
        return None
    try:
        proof = json.loads(state["proof"])
        parents = _pipeline_parents(conn, task["id"])
        if (proof["binding"] == _binding(conn, task, lane, parents=parents) and proof["passed"] > 0
                and proof["administrative"] == _administrative(task, parents)
                and task["workspace_kind"] == "dir" and task["workspace_path"] == proof["plan"]["source"]
                and _snapshot(proof["plan"])[0] == proof["snapshot"]):
            return proof
    except _EVIDENCE_ERRORS:
        pass
    return None


def _pause(conn, task, lane, state, *, run_id=None, unstarted=False, reason=None):
    tid = task["id"]
    preparation = state["prep_id"] if state else None
    refused = state["refused"] if state else None
    if preparation and state["proof"] and kb._task_status(conn, preparation) in {"done", "archived"}:
        # The previously proved episode ended; a newly invalid proof needs responsible preparation.
        preparation = None
    new_episode = preparation is None
    if run_id is not None and not unstarted and state and state["proof"]:
        try:
            old = json.loads(state["proof"])
            current, _prepared = _snapshot(old["plan"])
            refused = _digest([_binding(conn, task, lane), current])
        except _EVIDENCE_ERRORS:
            pass  # Provenance/permission already changed; a repaired environment must pass the probe again.
    if preparation is None:
        preparation = kb.create_task(
            conn, title=f"Terran · preparação de ambiente · {tid}", assignee="case", created_by="scv-environment",
            idempotency_key=f"scv-environment:{tid}:{kb._new_task_id()}", workspace_kind="scratch", project_id="",
            tenant=task["tenant"], priority=task["priority"],
            body=f"Cartão {tid}, papel {task['assignee']}, etapa {lane}. Prepare uma área própria para o papel. "
                 "Confira os insumos e emita uma prova pela operação documentada em docs/scv-environment.md. "
                 "Só conclua a preparação depois de a emissão passar; não conclua nem devolva o cartão técnico.",
        )
    kb._link(conn, preparation, tid)
    conn.execute("INSERT INTO scv_environments(task_id, prep_id, refused) VALUES (?, ?, ?) "
                 "ON CONFLICT(task_id) DO UPDATE SET prep_id = excluded.prep_id, refused = excluded.refused, "
                 "proof = NULL, consumed_run = NULL, launched = 0", (tid, preparation, refused))
    if unstarted:
        conn.execute("UPDATE tasks SET current_run_id = NULL, started_at = CASE WHEN "
                     "(SELECT count(*) FROM task_runs WHERE task_id = ?) = 1 THEN NULL ELSE started_at END WHERE id = ?",
                     (tid, tid))
        conn.execute("DELETE FROM task_events WHERE task_id = ? AND run_id = ?", (tid, run_id))
        conn.execute("DELETE FROM task_runs WHERE task_id = ? AND id = ?", (tid, run_id))
        run_id = None
    elif run_id is not None:
        kb._end_run(conn, tid, status="blocked", outcome="dependency_wait", summary=reason)
    conn.execute("UPDATE tasks SET status = 'todo', claim_lock = NULL, claim_expires = NULL, "
                 "worker_pid = NULL, worker_started_at = NULL, block_kind = 'dependency' WHERE id = ?", (tid,))
    if new_episode or run_id is not None or unstarted:
        kb._append_event(conn, tid, "dependency_wait", {"kind": "dependency", "source_status": lane,
                         "reason": BLOCK_KIND, "parent": preparation}, run_id=run_id)


def waiting(conn, tid):
    state = _row(conn, tid)
    return bool(state and state["prep_id"] and not state["proof"])


def has_unconsumed(conn, tid):
    state = _row(conn, tid)
    return bool(state and state["proof"] and state["consumed_run"] is None)


def preparation_id(conn, tid):
    state = _row(conn, tid)
    return state["prep_id"] if state else None


def admit(conn, task, lane):
    """Under the claim's IMMEDIATE transaction. A refusal never opens a run."""
    state = _row(conn, task["id"])
    if state and state["consumed_run"] is None and _proof(conn, task, lane, state):
        return True
    _pause(conn, task, lane, state)
    return False


def consume(conn, task, run_id):
    """Bind the proof to the run and publish the correct parent view atomically."""
    tid = task["id"]
    conn.execute("UPDATE scv_environments SET consumed_run = ? WHERE task_id = ?", (run_id, tid))
    if _delivery(task):
        # A claim can be handed to the worker without going through the dispatcher.
        # Hide finished infrastructure waits from the Approver's decision/turn readers.
        # The preparation card, episode record and dependency_wait event remain auditable.
        conn.execute("DELETE FROM task_links WHERE child_id = ? AND parent_id IN ("
                     "SELECT p.id FROM tasks p WHERE p.status IN ('done', 'archived') "
                     f"AND {_PREPARATION})", (tid,))


def claim_and_open_run(
    conn: sqlite3.Connection, task_id: str, source_status: str, lock: str, expires: int, now: int,
    *, event_extra: dict | None = None, expect_assignee: str | None = None,
) -> int | None:
    """Under the caller's transaction, admit, CAS the lane and record the new run."""
    if kb.refuse_busy_workspace_claim(conn, task_id):
        return None
    task = conn.execute(
        "SELECT * FROM tasks WHERE id = ? AND status = ? AND claim_lock IS NULL "
        "AND (? IS NULL OR assignee = ?)", (task_id, source_status, expect_assignee, expect_assignee),
    ).fetchone()
    if task is None:
        return None
    protected = task["assignee"] in ROLES
    if protected and not admit(conn, task, source_status):
        return None
    cur = conn.execute(
        """
        UPDATE tasks
           SET status        = 'running',
               claim_lock    = ?,
               claim_expires = ?,
               started_at    = COALESCE(started_at, ?)
         WHERE id = ? AND status = ?
           AND claim_lock IS NULL AND (? IS NULL OR assignee = ?)
        """,
        (lock, expires, now, task_id, source_status, expect_assignee, expect_assignee),
    )
    if cur.rowcount != 1:
        return None
    trow = conn.execute(
        "SELECT assignee, max_runtime_seconds, current_step_key, model_override, provider_override "
        "FROM tasks WHERE id = ?", (task_id,),
    ).fetchone()
    run_cur = conn.execute(
        """
        INSERT INTO task_runs (
            task_id, profile, step_key, status, claim_lock, claim_expires, max_runtime_seconds, started_at
        ) VALUES (?, ?, ?, 'running', ?, ?, ?, ?)
        """,
        (
            task_id, trow["assignee"] if trow else None, trow["current_step_key"] if trow else None,
            lock, expires, trow["max_runtime_seconds"] if trow else None, now,
        ),
    )
    run_id = run_cur.lastrowid
    conn.execute("UPDATE tasks SET current_run_id = ? WHERE id = ?", (run_id, task_id))
    if protected:
        consume(conn, task, run_id)
    route = ({"assignee": trow["assignee"], "model_override": trow["model_override"],
              "provider_override": trow["provider_override"]} if trow else {})
    kb._append_event(conn, task_id, "claimed",
                     {"lock": lock, "expires": expires, "run_id": run_id, **route, **(event_extra or {})},
                     run_id=run_id)
    return run_id


def administrative_run(conn, tid, run_id):
    state = _row(conn, tid)
    return bool(state and state["consumed_run"] == run_id and state["proof"]
                and json.loads(state["proof"]).get("administrative"))


def claimed_workspace(task, *, board):
    from hermes_cli import kanban_db_workspace as workspace_db

    if task.assignee in ROLES:
        return task.workspace_path, None  # Bound at issuance; do not recreate or fall back.
    if task.workspace_kind == "worktree":
        return workspace_db._resolve_worktree_workspace(task, board=board)
    return workspace_db.resolve_workspace(task, board=board), None


def record_claimed_workspace(conn, task, workspace, resolved_branch):
    from hermes_cli import kanban_db_workspace as workspace_db

    if task.assignee not in ROLES:
        workspace_db.set_workspace_path(conn, task.id, str(workspace))
    if task.workspace_kind == "worktree":
        branch = resolved_branch or (task.branch_name or "").strip() or f"wt/{task.id}"
        workspace_db.set_branch_name(conn, task.id, branch)


def require_spawn_connection(task, conn):
    if conn is None and task.assignee in ROLES:
        raise AdmissionLost


def _guarded_start(conn, task, workspace, start):
    if task.assignee not in ROLES:
        return start()
    require_spawn_connection(task, conn)
    started, result = spawn(conn, task, workspace, start)
    if not started:
        raise AdmissionLost
    return result


def dispatch_spawn(conn, task, workspace, board, spawn_fn, default_spawn):
    if spawn_fn is not None:
        return _guarded_start(conn, task, workspace, lambda: spawn_fn(task, workspace, board=board))
    if task.assignee in ROLES:
        return default_spawn(task, workspace, board=board, scv_conn=conn)
    return default_spawn(task, workspace, board=board)


def launch_worker(conn, task, workspace, cmd, env, log_f):
    def start():
        return subprocess.Popen(
            cmd,
            cwd=workspace if os.path.isdir(workspace) else None,
            stdin=subprocess.DEVNULL,
            stdout=log_f,
            stderr=subprocess.STDOUT,
            env=env,
            start_new_session=True,  # detached-spawn: ok — restart-safe kanban worker, must survive the dispatcher
            creationflags=subprocess.CREATE_NO_WINDOW if kb._IS_WINDOWS else 0,
        )

    try:
        # The child retains its inherited log FD; on refusal no child was launched.
        return _guarded_start(conn, task, workspace, start)
    except AdmissionLost:
        log_f.close()
        raise
    except FileNotFoundError as exc:
        log_f.close()
        raise RuntimeError(
            "`hermes` executable not found on PATH. "
            "Install Hermes Agent or activate its venv before running the kanban dispatcher."
        ) from exc


def spawn(conn, claimed, workspace, start):
    """Second gate, serialized with card writes, immediately around the process start."""
    with kb.write_txn(conn):
        task = _task_row(conn, claimed.id)
        if (task is None or task["status"] != "running" or task["current_run_id"] != claimed.current_run_id
                or task["assignee"] != claimed.assignee or task["claim_lock"] != claimed.claim_lock):
            return False, None
        run_id = task["current_run_id"]
        lane = kb._retry_status_for_run(conn, claimed.id, run_id)
        state = _row(conn, claimed.id)
        if state and state["launched"]:
            return False, None
        if (state and state["consumed_run"] == run_id and workspace == task["workspace_path"]
                and (not state["prep_id"] or kb._task_status(conn, state["prep_id"]) in {"done", "archived"})
                and kb._parents_satisfied(conn, claimed.id) and _proof(conn, task, lane, state)):
            result = start()
            conn.execute("UPDATE scv_environments SET launched = 1, prep_id = NULL WHERE task_id = ?", (claimed.id,))
            return True, result
        _pause(conn, task, lane, state, run_id=run_id, unstarted=True)
        return False, None


def defer(conn, task_id, run_id, reason):
    """Worker-owned return without changing role, step, retry or review counters."""
    kb._assert_not_delegated_child_mutation()
    with kb.write_txn(conn):
        task = _task_row(conn, task_id)
        if (run_id is None or task is None or task["assignee"] not in ROLES or task["status"] != "running"
                or task["current_run_id"] != run_id):
            return False
        lane = kb._retry_status_for_run(conn, task_id, run_id)
        _pause(conn, task, lane, _row(conn, task_id), run_id=run_id, reason=reason)
        return True


def main():
    """Prepare a proven SCV stage or return an owned stage to CASE."""
    from hermes_cli import kanban_db_connect as kbc
    from hermes_cli.profiles import current_profile_name

    parser = argparse.ArgumentParser(description=main.__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    inventory = actions.add_parser("inventory", help="hash already-proven installation roots")
    inventory.add_argument("roots", nargs="+")
    prove = actions.add_parser("prove")
    prove.add_argument("--board", required=True)
    prove.add_argument("task_id")
    prove.add_argument("recipe", type=Path)
    pause = actions.add_parser("return")
    pause.add_argument("reason")
    args = parser.parse_args()
    try:
        own_task = os.environ.get("HERMES_KANBAN_TASK", "")
        profile = current_profile_name()
        if args.action == "return":
            _require(own_task and profile in ROLES, "return requires an owned SCV worker context")
            with kbc.connect_closing() as conn:
                card = _task_row(conn, own_task)
                _require(card and card["assignee"] == profile and card["claim_lock"] == os.environ.get("HERMES_KANBAN_CLAIM_LOCK"),
                         "worker does not own this stage")
                _require(kb.block_task(conn, own_task, kind=BLOCK_KIND, reason=args.reason,
                                       expected_run_id=int(os.environ["HERMES_KANBAN_RUN_ID"])),
                         "stage is no longer owned")
                print(f"SCV stage waiting for CASE: {preparation_id(conn, own_task)}")
            return
        _require(profile == "case", "run preparation from a local CASE session")
        if args.action == "inventory":
            roots = tuple(_path(p) for p in args.roots)
            _require(all(root.is_dir() for root in roots), "inventory expects existing directories")
            print(json.dumps({str(root): _inventory(root, roots)[0] for root in roots}, indent=2))
            return
        _require(not own_task or args.board == kb.get_current_board(), "CASE worker may prove only its pinned board")
        _require(kb.board_exists(args.board), "board does not exist")
        with kb.scoped_current_board(kb._require_slug(args.board)), kbc.connect_closing() as conn:
            issuer = None
            if own_task:
                issuer = (own_task, int(os.environ["HERMES_KANBAN_RUN_ID"]), os.environ["HERMES_KANBAN_CLAIM_LOCK"])
            print(f"SCV environment proved: {issue(conn, args.task_id, _load(args.recipe), issuer=issuer)} case(s) passed")
    except _EVIDENCE_ERRORS as exc:
        parser.exit(1, f"SCV environment operation refused: {exc}\n")


if __name__ == "__main__":
    main()
