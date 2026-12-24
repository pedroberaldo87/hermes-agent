"""The shell that starts a DM runner in a Store install cannot run the packaged Python (#173852)."""
import shlex
import sys
from pathlib import Path

import pm.user_facing
from bots import dm_delivery
from bots import relay as bot_relay
from pm.filesystem import native
from pm.registry import get_package
from pm.store import current_target


def test_a_packaged_install_starts_dm_runners_with_the_python_copy_outside_the_package(tmp_path, monkeypatch):
    class _Store:
        def entry(self, name):
            return tmp_path / "tools" / name

    class _Facts:
        def get(self, name):
            return {"entry": "python-copy"}

    binary = get_package("python").binary(_Store().entry("python-copy"), current_target())
    if binary is None:
        binary = tmp_path / "tools" / "python-copy" / "bin" / "python3"
        binary.parent.mkdir(parents=True)
        binary.write_bytes(b"")
    monkeypatch.setattr(pm.user_facing, "applies", lambda: True)
    monkeypatch.setattr(pm.user_facing, "in_package", lambda: True)
    monkeypatch.setattr(pm.user_facing, "writable_copy", lambda name: (_Facts(), _Store()))
    expected = Path(native(binary)).as_posix()

    delivery = dm_delivery._delivery_command(["hermes"], str(tmp_path / "dm.txt"), stdin_file=False)
    waiter = bot_relay.waiter_command(tmp_path, {"id": "d1", "target_handle": "a", "target_connection": "b"})

    for command in (delivery, waiter):
        assert Path(shlex.split(command)[0]).as_posix() == expected
        assert shlex.split(command)[0] != sys.executable
