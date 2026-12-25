"""A ``profile`` beside ``goal`` in a flat delegate_task call reaches task routing."""

import json
import unittest

from tests.tools.test_delegate import _make_mock_parent


class TestTopLevelProfile(unittest.TestCase):
    def test_a_top_level_profile_is_not_silently_dropped(self):
        """The default backend declares no ``profile``: the flat call is refused, not run on the parent's model."""
        import run_agent

        out = run_agent.AIAgent._dispatch_delegate_task(
            _make_mock_parent(depth=0), {"goal": "review the change", "profile": "software"})

        self.assertIn("profile", json.loads(out)["error"])
