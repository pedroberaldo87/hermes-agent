"""The ``[a]lways`` grain of a plugin approval rule."""

import hashlib


def plugin_rule_key(tool_name: str, description: str, rule_key: str) -> str:
    """*rule_key* without edge whitespace; when that leaves nothing, the tool name plus a hash of
    *description*. The ``pre_tool_call`` directive strips too, so a key saved from either entry
    point matches the other."""
    rule_key = (rule_key or "").strip()
    return rule_key or f"{tool_name}:{hashlib.sha256(description.encode('utf-8')).hexdigest()[:12]}"
