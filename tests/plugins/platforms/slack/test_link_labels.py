"""An unmatched ``[`` in prose does not become the start of a later Markdown link's label."""

from plugins.platforms.slack.adapter import SlackAdapter


def test_unmatched_bracket_does_not_start_a_later_link_label():
    adapter = SlackAdapter.__new__(SlackAdapter)
    result = adapter.format_message("say “[Image: strip” here ([Image block](https://example.com/d))")
    assert result == "say “[Image: strip” here (<https://example.com/d|Image block>)"
