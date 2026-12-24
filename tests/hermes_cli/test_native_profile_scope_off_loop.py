"""Native HTTP profile selector resolution must not run on the event loop thread."""
import asyncio
import threading
from types import SimpleNamespace

from starlette.datastructures import QueryParams


def test_profile_selectors_resolve_off_the_event_loop(monkeypatch):
    from hermes_cli.dashboard_auth import native_http

    threads = []
    monkeypatch.setattr(native_http, "_own_profile", lambda *a, **k: threads.append(threading.get_ident()))

    async def body():
        return {"profile": "mine"}

    request = SimpleNamespace(
        url=SimpleNamespace(path="/api/config"), method="POST", query_params=QueryParams("profile=mine"),
        headers={"content-type": "application/json"}, json=body)

    async def run():
        await native_http._check_profile_scope(request, "owner")
        return threading.get_ident()

    loop_thread = asyncio.run(run())

    assert len(threads) == 2
    assert loop_thread not in threads
