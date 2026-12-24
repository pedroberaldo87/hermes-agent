"""Chromium rejects ``socks5h://``, so its launch env must say ``socks5://``."""

from browser import launcher


def test_launch_env_rewrites_socks5h_proxy_for_chromium_only(tmp_path, monkeypatch):
    seen = {}

    def _spawn(argv, env, udd):
        seen.update(env)
        raise OSError("stop before launching")

    monkeypatch.setattr(launcher, "_spawn", _spawn)
    env = {"ALL_PROXY": "socks5h://proxy.example:1080", "https_proxy": "http://proxy.example:3128"}

    launcher._launch_owned("key", "chromium", str(tmp_path / "udd"), ephemeral=True, packaged=False, headed=False,
                           extra_args=None, env=env, timeout=None, home_key="home", sandbox_bypass=False)

    assert seen["ALL_PROXY"] == "socks5://proxy.example:1080"
    assert seen["https_proxy"] == "http://proxy.example:3128"
    assert env["ALL_PROXY"] == "socks5h://proxy.example:1080"
