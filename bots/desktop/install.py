"""Install the Bot Desktop packages on the gateway host from a Desktop client.

The install runs the distro command from ``runtime.install_command()`` (apt/dnf/pacman) as a child
process on THIS host. Privilege comes from the same masked ``sudo.request`` card the terminal tool
raises: ``sudo -n true`` is probed first (NOPASSWD / cached timestamp hosts never see a prompt); when
a password is needed the caller-supplied ``ask_password`` blocks on the card and the value is served
once to sudo's askpass helper (``-A``) through a private FIFO, never logged, never written to disk or
placed on the command line. Askpass rather than ``-S``: an interactive PAM module ahead of pam_unix
(a fingerprint reader) consumes a password already buffered on stdin; ``-S`` remains only where
askpass cannot work. Output lines
stream through ``on_line`` so the pane can show apt's progress; the return value is the exit code.

One install per profile at a time; a second request while one runs is refused.
"""

from __future__ import annotations

import contextlib
import logging
import os
import selectors
import shlex
import shutil
import signal
import subprocess
import tempfile
import threading
from pathlib import Path
import time
from typing import Callable, Iterator, Optional

from hermes_constants import hermes_home_key
from bots.desktop import runtime
from terminal_backends.sudo_askpass import CAPABILITY_PROBE

logger = logging.getLogger(__name__)

_install_lock = threading.Lock()
# Installs are host-global but the gateway (Install card) and the CLI (`screen install`) are separate
# processes, so the slot is a non-blocking flock on a file in the profile's state dir, held for the life
# of the install.
_slot_files: dict[str, object] = {}


NO_SUDO = -2  # install_packages: unprivileged host without sudo; the on_line stream carried the command to run as root


class InstallBusy(RuntimeError):
    pass


def _try_flock(path: Path):
    """Open + non-blocking exclusive flock; None when another process holds it."""
    import fcntl  # windows-footgun: ok — Linux-only runtime (is_supported_host)
    path.parent.mkdir(parents=True, exist_ok=True)
    fh = open(path, "a+", encoding="utf-8")
    try:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        fh.close()
        return None
    return fh


def claim() -> str:
    """Atomically take this profile's install slot; raises :class:`InstallBusy` when taken. A caller that
    claims before handing off to a worker passes ``claimed=True`` to :func:`install_packages`, which then
    owns releasing it — a check-then-spawn pair (a read-only check + later claim on the worker) lets
    two Install clicks both pass the check."""
    key = hermes_home_key()
    with _install_lock:
        if key in _slot_files:
            raise InstallBusy("an install is already running for this profile")
        fh = _try_flock(runtime.state_dir() / "install.lock")
        if fh is None:
            raise InstallBusy("an install is already running for this profile (another process)")
        _slot_files[key] = fh
    return key


def release(key: str) -> None:
    with _install_lock:
        fh = _slot_files.pop(key, None)
    if fh is not None:
        fh.close()  # closing drops the flock


def install_packages(*, ask_password: Callable[[], str], on_line: Callable[[str], None],
                     timeout_seconds: float = 900.0, claimed: bool = False) -> int:
    """Run the package install; returns the process exit code (0 = success, ``-1`` = cancelled,
    :data:`NO_SUDO` = unprivileged host without sudo — the command to run by hand was streamed).
    ``claimed=True``: the caller already holds the slot via :func:`claim`; it is released here either way."""
    key = hermes_home_key() if claimed else None
    try:
        if not runtime.is_supported_host():
            raise RuntimeError("Bot Desktop runs on Linux gateway hosts only")
        cmd = runtime.install_command()
        if cmd is None:
            raise RuntimeError("no supported package manager (apt-get, dnf, pacman) found on this host")
        if key is None:
            key = claim()
        return _run(cmd, ask_password=ask_password, on_line=on_line, timeout_seconds=timeout_seconds)
    finally:
        if key is not None:
            release(key)


def _sudo_nopasswd() -> bool:
    try:
        return subprocess.run(["sudo", "-n", "true"], capture_output=True, timeout=3,
                              stdin=subprocess.DEVNULL, check=False).returncode == 0
    except Exception:
        return False


def _sudo_askpass_supported() -> bool:
    """The terminal tool's probe: this sudo takes ``-A`` and a helper under TMPDIR can run."""
    try:
        return subprocess.run(["bash", "-c", CAPABILITY_PROBE], capture_output=True, timeout=3,
                              stdin=subprocess.DEVNULL, check=False).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


@contextlib.contextmanager
def _askpass_helper(password: str) -> Iterator[str]:
    """Path of a ``SUDO_ASKPASS`` program that hands ``password`` out exactly once, at the moment
    sudo asks for it. The secret travels through a 0600 FIFO in a private directory."""
    # The directory the probe tested: gettempdir() would also honour TEMP and TMP, which it did not.
    # no-tmp: ok — the probe's own ${TMPDIR:-/tmp} fallback
    with tempfile.TemporaryDirectory(prefix="hermes-sudo-", dir=os.environ.get("TMPDIR") or "/tmp") as tmp:
        fifo, helper = os.path.join(tmp, "p"), os.path.join(tmp, "askpass")
        os.mkfifo(fifo, 0o600)  # windows-footgun: ok — Linux-only (is_supported_host)
        with open(helper, "w", encoding="utf-8") as fh:
            fh.write(f"#!/bin/sh\nexec /bin/cat {shlex.quote(fifo)}\n")
        os.chmod(helper, 0o700)

        def _serve() -> None:
            with contextlib.suppress(OSError):
                with open(fifo, "wb") as out:  # blocks until the helper opens the other end
                    os.unlink(fifo)  # one delivery: a retry after a wrong password finds nothing
                    out.write((password + "\n").encode("utf-8"))

        writer = threading.Thread(target=_serve, daemon=True)
        writer.start()
        try:
            yield helper
        finally:
            # sudo never asked (cached credential, fingerprint accepted): release the blocked writer.
            with contextlib.suppress(OSError):
                fd = os.open(fifo, os.O_RDONLY | os.O_NONBLOCK)  # windows-footgun: ok — Linux-only
                try:
                    writer.join(1.0)
                finally:
                    os.close(fd)


def _run(cmd: str, *, ask_password: Callable[[], str], on_line: Callable[[str], None],
         timeout_seconds: float) -> int:
    argv = shlex.split(cmd)
    stdin_payload: Optional[str] = None
    channel: contextlib.AbstractContextManager[Optional[str]] = contextlib.nullcontext()
    if argv[0] == "sudo":
        if shutil.which("sudo") is None:
            # Minimal containers ship no sudo: a password card would be a dead end. Hand the human the
            # exact command for the host instead.
            on_line(f"install needs root and this host has no sudo; run on the host as root: {cmd[len('sudo '):]}")
            return NO_SUDO
        if not _sudo_nopasswd():
            password = ask_password() or ""
            if not password:
                on_line("install cancelled: no sudo password provided")
                return -1
            # -A: sudo asks the helper only when PAM wants a password. -S (password on stdin) stays for
            # a sudo without askpass or a noexec TMPDIR. -p '': no prompt text in the streamed output.
            if _sudo_askpass_supported():
                argv = ["sudo", "-A", "-p", "", *argv[1:]]
                channel = _askpass_helper(password)
            else:
                argv = ["sudo", "-S", "-p", "", *argv[1:]]
                stdin_payload = password + "\n"
    on_line(f"$ {cmd}")
    env = {"DEBIAN_FRONTEND": "noninteractive", "LC_ALL": "C.UTF-8"}
    with channel as helper:
        if helper:
            env["SUDO_ASKPASS"] = helper
        # Short-lived and awaited: the group exists so _kill_group's timeout kill reaches apt/dnf under sudo.
        proc = subprocess.Popen(  # windows-footgun: ok — Linux-only (is_supported_host)
            argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            env={**os.environ, **env}, start_new_session=True)  # detached-spawn: ok — awaited, group-killed on timeout
        try:
            if stdin_payload is not None:
                proc.stdin.write(stdin_payload.encode("utf-8"))  # type: ignore[union-attr]
            proc.stdin.close()  # type: ignore[union-attr]
        except OSError:
            pass
        try:
            if _drain_until(proc, on_line, time.monotonic() + timeout_seconds):
                return proc.wait()
            _kill_group(proc)
            on_line(f"install timed out after {timeout_seconds:.0f}s; the package manager may still be running as root")
            return proc.returncode if proc.returncode is not None else -9
        finally:
            proc.stdout.close()  # type: ignore[union-attr]
            if proc.poll() is None:  # the drain raised (a failing on_line sink): the slot is released, so no orphan
                _kill_group(proc)


_TERM_GRACE_SECONDS = 5.0


def _drain_until(proc: subprocess.Popen, on_line: Callable[[str], None], deadline: float) -> bool:
    """Stream ``proc.stdout`` lines to ``on_line`` until EOF (``True``) or ``deadline`` (``False``).

    Readiness-polled rather than a blocking ``for line in proc.stdout``: from an unprivileged Hermes no
    signal reaches a root-owned apt/dnf child, and that child keeps the pipe's write end open, so a
    blocking read would never see EOF and the profile's install slot would be held forever.
    """
    fd = proc.stdout.fileno()  # type: ignore[union-attr]
    buf = b""
    with selectors.DefaultSelector() as sel:
        sel.register(fd, selectors.EVENT_READ)
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return False
            if not sel.select(timeout=min(remaining, 1.0)):
                continue
            chunk = os.read(fd, 65536)
            if not chunk:
                if buf:
                    on_line(buf.decode("utf-8", "replace"))
                return True
            *lines, buf = (buf + chunk).split(b"\n")
            for line in lines:
                on_line(line.decode("utf-8", "replace"))


def _kill_group(proc: subprocess.Popen) -> None:
    """The package manager runs in its own session (start_new_session); killing only sudo would leave
    apt/dnf running as root with the dpkg lock while the slot is released, so the whole group goes: TERM
    first so dpkg can finish its transaction, KILL after the grace. Best effort — as non-root neither
    signal reaches a root-owned child, which is why the caller never waits on EOF."""
    def _group_gone() -> bool:
        try:
            os.killpg(proc.pid, 0)  # windows-footgun: ok — Linux-only (is_supported_host)
        except ProcessLookupError:
            return True
        except PermissionError:
            return False  # a root-owned child is still there
        return False

    for sig, grace in ((signal.SIGTERM, _TERM_GRACE_SECONDS), (signal.SIGKILL, 1.0)):  # windows-footgun: ok — Linux-only (is_supported_host)
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, sig)  # windows-footgun: ok — Linux-only (is_supported_host)
        with contextlib.suppress(subprocess.TimeoutExpired):
            proc.wait(timeout=grace)
        # The leader (sudo / the package manager) going away is not the end: wait for the whole group so a
        # TERM-ignoring descendant gets the KILL round instead of surviving with the dpkg lock.
        deadline = time.monotonic() + grace
        while time.monotonic() < deadline and not _group_gone():
            time.sleep(0.05)
        if _group_gone():
            return
