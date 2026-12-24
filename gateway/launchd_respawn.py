"""Ask launchd for a restarting gateway's replacement.

Its own module because a running gateway can hold ``gateway.restart`` from before ``hermes update``
and import ``gateway.restart_when_idle`` afterwards. That file may not need a name ``gateway.restart``
gained later, so it imports this one, which no older process has cached.
"""

import os
import shlex
import subprocess
import sys
from collections.abc import Mapping

from gateway.restart import launchd_service_label


def spawn_launchd_respawn_nudge(
    pid: int, *, via_service: bool, environ: Mapping[str, str] | None = None, platform: str = sys.platform,
    uid: int | None = None,
) -> bool:
    """Ask launchd for the replacement of a gateway about to stop for a service restart.

    A ``gui`` domain in on-demand-only mode holds the ``KeepAlive`` respawn ("pending spawn") for
    hours. ``kickstart`` is an explicit demand and, without ``-k``, leaves a running job alone. The
    helper is detached so it outlives the job; it waits for *pid* to exit (however long the teardown
    takes), then asks a few times because a launcher wrapper may still hold the job for a moment.
    The job is loaded in ``gui/<uid>`` or ``user/<uid>``, so it tries both. True when spawned.
    """
    label = launchd_service_label(environ, platform=platform)
    if not via_service or not label:
        return False
    if uid is None:
        uid = os.getuid()  # windows-footgun: ok — reached only with a darwin launchd label
    gui, user = (shlex.quote(f"{domain}/{uid}/{label}") for domain in ("gui", "user"))
    script = (
        f"while kill -0 {int(pid)} 2>/dev/null; do sleep 1; done; "
        f"for _ in 1 2 3 4 5; do sleep 2; "
        f"launchctl kickstart {gui} >/dev/null 2>&1 || launchctl kickstart {user} >/dev/null 2>&1; done"
    )
    try:
        subprocess.Popen(
            ["/bin/bash", "-c", script], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, start_new_session=True,  # detached-spawn: ok — must outlive the gateway
        )
    except OSError:
        return False
    return True
