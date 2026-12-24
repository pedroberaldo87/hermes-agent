"""Which spawn-window children the MCP stdio ledger may claim (and later SIGTERM) (#134611)."""

import os
import subprocess
import sys

import pytest

from tools.mcp import runtime

_SLEEP = [sys.executable, "-c", "import time; time.sleep(60)"]


def _reap(*children):
    for child in children:
        child.kill()
        child.wait(timeout=10)
        if child.stderr:
            child.stderr.close()


def test_a_cron_external_worker_spawned_in_the_window_is_not_claimed():
    worker = subprocess.Popen([*_SLEEP, "--external-worker-file", "payload.json"])
    server = subprocess.Popen(_SLEEP)
    try:
        assert runtime._filter_mcp_children({worker.pid, server.pid}) == {server.pid}
    finally:
        _reap(worker, server)


@pytest.mark.skipif(not os.path.isdir("/proc/self/fd"), reason="ownership proof needs /proc")
def test_only_the_child_holding_this_connections_stderr_pipe_is_claimed():
    read_fd, write_fd = os.pipe()
    server = subprocess.Popen(_SLEEP, stderr=write_fd)
    other = subprocess.Popen(_SLEEP, stderr=subprocess.PIPE)
    try:
        assert runtime._filter_mcp_children({server.pid, other.pid}, write_fd) == {server.pid}
    finally:
        _reap(server, other)
        os.close(read_fd)
        os.close(write_fd)
