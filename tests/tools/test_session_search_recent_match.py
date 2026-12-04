"""A message delivered minutes ago stays findable by session_search (#163522)."""
import json
import time

import pytest

from persistence_assembly import open_persistence, open_persistence_reader, profile_scope
from tests.fixtures.storage_holder import raw_holder
from tests.fixtures.storage_seed import seed_messages, seed_session
from tools.registry import registry
from tools.session_search_tool import session_search


@pytest.fixture
def db(tmp_path):
    with open_persistence(profile_scope(home=tmp_path), eager=True) as handle:
        yield handle


@pytest.fixture
def persistence(tmp_path):
    with open_persistence_reader(tmp_path) as handle:
        yield handle


@pytest.fixture
def alert_id(db):
    """Four older sessions that repeat the term, then one short alert that just arrived."""
    old = int(time.time()) - 7200
    for index in range(4):
        session_id = f"older_{index}"
        seed_session(db, session_id, "cli")
        for _ in range(6):
            seed_messages(db, session_id, {"role": "user", "content": "needle " * 40})
        raw_holder(db)._execute_write(lambda conn, sid=session_id: conn.execute(
            "UPDATE messages SET timestamp = ? WHERE session_id = ?", (old, sid)))
    seed_session(db, "chat_now", "telegram")
    seed_session(db, "cron_alert", "cron")
    return seed_messages(db, "cron_alert", {"role": "assistant", "content": "needle: the run stopped at 10:34"})[0]


def found(raw):
    result = raw if isinstance(raw, dict) else json.loads(raw)
    assert result["success"] is True, result
    return [hit["session_id"] for hit in result["results"]]


def test_recent_match_outranks_older_ranked_sessions(db, persistence, alert_id):
    """The user quotes back what the agent just sent. Its row is short (low BM25 weight), so pure rank pushes
    it below discovery's small limit and the agent reports the message does not exist."""
    assert "cron_alert" in found(session_search(query="needle", limit=3, db=db, persistence=persistence,
                                                current_session_id="chat_now"))


def test_recent_match_survives_the_sessions_own_newer_searches(db, persistence, alert_id):
    """Each failed attempt writes a text-less assistant row whose tool_calls hold the query, so the newest
    matches are the agent's own lookups; they must not bury the row sought."""
    raw_holder(db)._execute_write(lambda conn: conn.execute(
        "UPDATE messages SET timestamp = ? WHERE id = ?", (time.time() - 300, alert_id)))
    for index in range(14):
        seed_messages(db, "chat_now", {"role": "assistant", "content": "", "tool_calls": [{
            "id": f"lookup_{index}", "type": "function", "function": {
                "name": "session_search", "arguments": json.dumps({"query": "needle"})}}]})
    assert "cron_alert" in found(session_search(query="needle", limit=3, db=db, persistence=persistence,
                                                current_session_id="chat_now"))


def test_recency_promotion_reaches_the_tool_call_bridge(db, persistence, alert_id):
    """A deferred session_search arrives through tool_call with the dispatcher's ``session_id`` and no
    ``current_session_id``; the registry handler must read the asking conversation from it."""
    assert "cron_alert" in found(registry.dispatch("session_search", {"query": "needle", "limit": 3},
                                                   db=db, persistence=persistence, session_id="chat_now"))
