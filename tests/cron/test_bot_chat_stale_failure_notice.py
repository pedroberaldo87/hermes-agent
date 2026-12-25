"""A parked Bot Chat failure notice is dropped once the job's incident closed while it waited."""
import json

import pytest

from bots import live_delivery as mailbox


@pytest.mark.parametrize("case", ["recovered", "still-failing", "delivery-notice"])
def test_parked_failure_notice_follows_its_incident(tmp_path, monkeypatch, case):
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
    job = {"id": "digest", "name": "Digest"}
    if case == "delivery-notice":
        job["_failure_incident_id"], _ = incidents.upsert_incident(
            "digest", "output delivery to telegram failed", failure_type=incidents.DELIVERY_FAILURE_TYPE)
    defer(key, job, "the job failed", tmp_path, for_failure=True)
    if case != "still-failing":
        incidents.close_incidents_for_recovered_job("digest")

    drain_legacy_pending()

    record = json.loads((tmp_path / "cron" / "bot_chat_pending" / f"{key}.json").read_text())
    dropped = case == "recovered"
    assert admitted == ([] if dropped else [key])
    assert record["status"] == ("suppressed" if dropped else "transferred")
