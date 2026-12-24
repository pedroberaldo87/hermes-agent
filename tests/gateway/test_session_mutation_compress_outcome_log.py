"""A manual compaction whose reply never reaches the viewer still leaves its outcome in the log."""
import asyncio
from contextlib import nullcontext
import logging
from types import SimpleNamespace

from gateway.session_mutation_compress import prepare_compress


class _AbortingCompressor:
    """A summary failure with ``abort_on_summary_failure``: the input comes back unchanged."""

    def __init__(self, *args, **kwargs):
        self._last_compress_aborted = False

    def compress(self, messages, **kwargs):
        self._last_compress_aborted = True
        return messages


def test_aborted_manual_compaction_is_logged_with_its_session(monkeypatch, caplog):
    rows = [SimpleNamespace(as_openai_message=lambda i=i: {'role': 'user', 'content': f'turn {i}'})
            for i in range(4)]
    store = SimpleNamespace(messages=SimpleNamespace(read_conversation=lambda target: rows),
                            sessions=SimpleNamespace(get=lambda target: None))
    policy = SimpleNamespace(safe_mode=True, config=lambda authority: {})
    monkeypatch.setattr('gateway.session_persistence.authority_persistence', lambda authority: store)
    monkeypatch.setattr('gateway.session_policy.restore_policy', lambda receipt: policy)
    monkeypatch.setattr('gateway.session_policy.policy_scope', lambda *args, **kwargs: nullcontext())
    monkeypatch.setattr('agent.context_compressor.ContextCompressor', _AbortingCompressor)
    authority = SimpleNamespace(runner=SimpleNamespace(
        _resolve_session_agent_runtime=lambda **kwargs: ('model', {})))
    live = SimpleNamespace(source=SimpleNamespace(platform='local'), route='route')
    prepared = {'snapshot': {'receipt': {'policy': {}}, 'target': 'session-under-test'}}

    with caplog.at_level(logging.INFO, logger='gateway.session_mutation_compress'):
        result = asyncio.run(prepare_compress(authority, live, {}, prepared))

    assert result['status'] == 'noop'
    assert any(record.levelno == logging.WARNING and 'session-under-test' in record.getMessage()
               for record in caplog.records)
