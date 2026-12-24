"""A parked Bot Chat failure notice is dropped once the job's incident closed while it waited."""
import json

import pytest

from bots import live_delivery as mailbox


@pytest.mark.parametrize("recovered", [True, False], ids=["recovered", "still-failing"])
def test_parked_failure_notice_follows_its_incident(tmp_path, monkeypatch, recovered):
    from cron import incidents
    from cron.bot_chat_legacy import defer, drain_legacy_pending

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / "state.db").write_text("")
    admitted = []

    def deliver(home, owner, message, *, delivery_id, notification_category="result", presentation=None):
        admitted.append(delivery_id)
        return {"status": "queued", "message": message, "delivery_id": delivery_id}

    monkeypatch.setattr(mailbox, "find_canonical_live_owner", lambda home: {"session_id": "bot"})
    monkeypatch.setattr(mailbox, "deliver_to_live_owner", deliver)

    incidents.upsert_incident("digest", "boom")
    key = "c" * 64
    defer(key, {"id": "digest", "name": "Digest"}, "the job failed", tmp_path, for_failure=True)
    if recovered:
        incidents.close_incidents_for_recovered_job("digest")

    drain_legacy_pending()

    record = json.loads((tmp_path / "cron" / "bot_chat_pending" / f"{key}.json").read_text())
    assert admitted == ([] if recovered else [key])
    assert record["status"] == ("suppressed" if recovered else "transferred")
