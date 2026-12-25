"""The origins ``browser_vault_list`` shows for an item."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import patch

from agent.vault_store import VaultItemMeta
from tools import browser_vault_tool


def test_list_names_the_website_of_an_item_whose_primary_origin_is_an_app():
    meta = VaultItemMeta(id="bw:1", kind="login", label="Example", origin="androidapp://com.example",
                         created_at="", allowed_origins=("https://example.com",))
    backend = SimpleNamespace(name="bitwarden", needs_unlock=False, list_items=lambda: [meta])
    with patch("agent.vault_backends.enabled_backends", return_value=[backend]):
        out = json.loads(browser_vault_tool.browser_vault_list())
    # Without it the model sees no saved login for the site and asks the user to save a second copy.
    assert out["items"][0]["allowed_origins"] == ["https://example.com"]
