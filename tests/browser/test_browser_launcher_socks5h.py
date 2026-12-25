"""Chromium reads ``socks5h://`` in its proxy variables as an HTTP proxy, so its launch env uses ``SOCKS_SERVER``."""

import pytest

from browser import launcher

_SOCKS = "socks5h://proxy.example:1080"
_HTTP = "http://proxy.example:3128"


@pytest.mark.parametrize("env, socks_server", [
    ({"ALL_PROXY": _SOCKS, "https_proxy": _HTTP}, "proxy.example:1080"),  # all_proxy wins in Chromium
    ({"HTTPS_PROXY": _SOCKS, "http_proxy": _SOCKS}, "proxy.example:1080"),
    ({"http_proxy": _HTTP, "https_proxy": _SOCKS}, None),  # one SOCKS_SERVER cannot express two proxies
])
def test_launch_env_hands_chromium_a_socks5h_proxy_as_socks_server(tmp_path, monkeypatch, env, socks_server):
    seen = {}

    def _spawn(argv, env, udd):
        seen.update(env)
        raise OSError("stop before launching")

    monkeypatch.setattr(launcher, "_spawn", _spawn)
    original = dict(env)

    launcher._launch_owned("key", "chromium", str(tmp_path / "udd"), ephemeral=True, packaged=False, headed=False,
                           extra_args=(), env=env, timeout=None, home_key="home", sandbox_bypass=False)

    assert seen == (original if socks_server is None else {"SOCKS_SERVER": socks_server, "SOCKS_VERSION": "5"})
    assert env == original
