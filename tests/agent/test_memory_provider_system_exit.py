"""A memory backend whose library calls ``sys.exit()`` must not take the process down."""

import json

from agent.memory_manager import MemoryManager
from tests.agent.test_memory_provider import FakeMemoryProvider


def test_system_exit_from_provider_tool_becomes_a_tool_error():
    class _Exits(FakeMemoryProvider):
        def handle_tool_call(self, tool_name, args, **kwargs):
            raise SystemExit(2)

    manager = MemoryManager()
    manager.add_provider(_Exits("builtin", tools=[{"name": "ext_tool", "description": "x", "parameters": {}}]))

    result = json.loads(manager.handle_tool_call("ext_tool", {}))

    assert "ext_tool" in result["error"]
