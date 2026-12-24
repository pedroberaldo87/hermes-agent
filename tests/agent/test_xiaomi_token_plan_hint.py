"""A 401 from Xiaomi's pay-as-you-go host names the Token Plan endpoint as a possible cause."""

from types import SimpleNamespace

from agent.turn_recovery import _print_nonretryable_auth_guidance


def test_xiaomi_401_mentions_the_token_plan_base_url():
    lines: list[str] = []
    agent = SimpleNamespace(log_prefix="", _vprint=lambda line, **_: lines.append(line))

    _print_nonretryable_auth_guidance(
        agent, SimpleNamespace(reason=None, error_context={}), status_code=401, provider="xiaomi",
        base_url="https://api.xiaomimimo.com/v1", model="mimo-v2.6-flash")

    assert any("XIAOMI_BASE_URL" in line for line in lines)
