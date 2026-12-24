"""A launchd service restart must demand its replacement, not only wait for KeepAlive (#53861)."""

import os
from unittest.mock import AsyncMock

import pytest

from gateway import launchd_respawn, restart_when_idle
from tests.gateway.restart_test_helpers import make_restart_runner


def _capture_popen(monkeypatch):
    spawned = []
    monkeypatch.setattr(launchd_respawn.subprocess, "Popen", lambda argv, **kwargs: spawned.append((argv, kwargs)))
    return spawned


def test_launchd_gateway_kickstarts_its_job_without_killing_a_live_one(monkeypatch):
    spawned = _capture_popen(monkeypatch)

    assert launchd_respawn.spawn_launchd_respawn_nudge(
        4242, via_service=True, environ={"XPC_SERVICE_NAME": "ai.hermes.gateway"}, platform="darwin", uid=501,
    )

    argv, kwargs = spawned[0]
    assert "while kill -0 4242 " in argv[-1]
    assert "launchctl kickstart gui/501/ai.hermes.gateway " in argv[-1]
    assert "|| launchctl kickstart user/501/ai.hermes.gateway " in argv[-1]
    assert " -k " not in argv[-1]
    assert kwargs["start_new_session"] is True


@pytest.mark.parametrize("via_service,label", [(True, "0"), (False, "ai.hermes.gateway")])
def test_non_launchd_or_detached_restart_spawns_nothing(monkeypatch, via_service, label):
    spawned = _capture_popen(monkeypatch)

    assert not launchd_respawn.spawn_launchd_respawn_nudge(
        4242, via_service=via_service, environ={"XPC_SERVICE_NAME": label}, platform="darwin", uid=501,
    )
    assert spawned == []


@pytest.mark.asyncio
@pytest.mark.parametrize("via_service", [True, False])
async def test_only_a_service_restart_demands_its_replacement_before_teardown(monkeypatch, via_service):
    runner, _adapter = make_restart_runner()
    calls = []
    runner.stop = AsyncMock(side_effect=lambda **_kwargs: calls.append("stop"))
    runner._launch_detached_restart_command = AsyncMock(return_value=True)
    monkeypatch.setattr(restart_when_idle, "spawn_launchd_respawn_nudge",
                        lambda pid, *, via_service: calls.append((pid, via_service)))

    assert runner.request_restart(detached=not via_service, via_service=via_service)
    await runner._restart_task

    assert calls == [(os.getpid(), via_service), "stop"]
