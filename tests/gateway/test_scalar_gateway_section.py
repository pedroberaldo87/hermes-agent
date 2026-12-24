"""A profile whose ``gateway:`` key is a plain string must not crash turn handling (#148585)."""
from types import SimpleNamespace

import pytest

from gateway.session_managed_worker import policy_if_managed


@pytest.mark.parametrize("section", ["running", ["telegram"], None, {}])
def test_a_non_mapping_gateway_section_means_no_managed_workers(section):
    policy = SimpleNamespace(ignore_user_config=False, kanban_json=None, config=lambda: {"gateway": section})
    assert policy_if_managed(policy) is None
