"""A persona/model marker must never take the next real prompt down with it in displayed history."""

from session_rules.turns import repair_message_sequence
from tui_gateway import server


def test_prompt_after_personality_switch_stays_visible_after_repair():
    history = [
        {"role": "user", "content": "[System: The user has changed the assistant's personality. Be terse]",
         "display_kind": "personality_switch"},
        {"role": "user", "content": "ACTUAL NEXT PROMPT"},
    ]

    repair_message_sequence(None, history)

    assert [m["text"] for m in server._history_to_messages(history)] == ["ACTUAL NEXT PROMPT"]


def test_prompt_welded_onto_a_model_switch_marker_is_still_shown():
    history = [
        {"role": "user", "content": "[System: The active model for this chat has changed to m. From this point "
         "forward, use this runtime metadata when answering questions about what model/provider is active.]",
         "display_kind": "model_switch"},
        {"role": "user", "content": "ACTUAL NEXT PROMPT"},
    ]

    repair_message_sequence(None, history)

    assert [m["text"] for m in server._history_to_messages(history)] == ["ACTUAL NEXT PROMPT"]
