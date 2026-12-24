"""The published main runtime follows a mid-turn fallback, so tool gates and message assembly agree."""
from unittest.mock import MagicMock, patch

from agent import auxiliary_client as aux


def test_vision_gate_identity_follows_an_activated_fallback():
    from agent.turn_context import _publish_runtime_main
    from run_agent import AIAgent

    with (
        patch("model_tools.get_tool_definitions", return_value=[]),
        patch("model_tools.check_toolset_requirements", return_value={}),
        patch("agent.process_bootstrap.OpenAI"),
    ):
        agent = AIAgent(api_key="test-key", base_url="https://openrouter.ai/api/v1",
                        provider="openrouter", model="test/primary", quiet_mode=True,
                        skip_context_files=True, skip_memory=True,
                        fallback_model={"provider": "xiaomi", "model": "mimo-v2.6-flash"})
        client = MagicMock()
        client.api_key, client.base_url = "fallback-key", "https://api.xiaomimimo.com/v1"
        try:
            _publish_runtime_main(agent)
            with patch("agent.auxiliary_client.resolve_provider_client",
                       return_value=(client, "mimo-v2.6-flash")):
                assert agent._try_activate_fallback() is True
            assert (aux._read_main_provider(), aux._read_main_model()) == ("xiaomi", "mimo-v2.6-flash")
        finally:
            aux.clear_runtime_main()
