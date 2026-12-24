"""The interrupt-while-waiting status line never reaches a viewer as reply text (#148973)."""

from gateway.session_settlement_recovery import completion_payload

SENTINEL = "Operation interrupted: waiting for model response (4.0s elapsed)."
ROW = {"admission_id": "a1", "request_id": "r1"}


def test_an_interrupted_turn_completes_without_the_status_line():
    complete = completion_payload(ROW, {"outcome": "interrupted"}, SENTINEL,
                                  {"result": {"interrupted": True, "local_viewer": True}})

    assert complete["status"] == "interrupted"
    assert complete["text"] == complete["content"] == ""


def test_a_completed_reply_quoting_the_status_line_is_kept():
    complete = completion_payload(ROW, {"outcome": "completed"}, SENTINEL, {"result": {}})

    assert complete["text"] == SENTINEL
