"""The Windows gateway keeps a timer pending so a dead self-pipe cannot hang worker results."""

from __future__ import annotations

import asyncio
import threading
import time

import pytest

from gateway import run_bootstrap


@pytest.mark.platforms("windows")
@pytest.mark.asyncio
async def test_worker_result_lands_during_startup_with_a_dead_self_pipe(monkeypatch):
    elapsed = []

    async def _runtime(*_args):
        loop = asyncio.get_running_loop()
        with monkeypatch.context() as patch:
            patch.setattr(loop, "_write_to_self", lambda: None)  # worker threads can no longer wake the loop
            started = time.monotonic()
            # wait_for's own timer is the only other wake-up, so without a heartbeat this takes 15s.
            await asyncio.wait_for(asyncio.to_thread(threading.Event().wait, 0.2), 15)
            elapsed.append(time.monotonic() - started)
        return True

    monkeypatch.setattr(run_bootstrap, "_start_gateway_runtime", _runtime)
    monkeypatch.setattr("hermes_cli.pool_claim.is_pool_unclaimed", lambda: False)

    assert await run_bootstrap.start_gateway() is True
    assert elapsed[0] < 10
