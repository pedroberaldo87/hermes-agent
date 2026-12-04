"""Judging one summarizer reply: why it must not become the checkpoint, and when the request is retried flat.

A route can refuse the role-typed transcript (#158684) with an error, or by answering with a tool call instead
of text. Both are failures of the request's shape: the same route gets the flat transcript once, and stays flat.
"""

from __future__ import annotations

import logging
from typing import Any

from agent.compaction.attempt import _raise_if_stale_attempt
from agent.error_classifier import FailoverReason, classify_api_error
from agent.message_sanitization import PROVIDER_ERROR_FINISH_REASONS

logger = logging.getLogger(__name__)

# RuntimeError marker raised when the summarizer's generation stopped on the output-token cap
# (``finish_reason == "length"``). Keep raise sites and classifier in sync.
_TRUNCATED_SUMMARY_MARKER = "finish_reason=length"


class SummaryReplyWasToolCall(RuntimeError):
    """The summarizer answered with a tool call and no text: a request-shape failure, so retry flat."""


def unusable_summary(content: str, *, refused: bool, reason: Any) -> str:
    """Why the summarizer's reply must not become the checkpoint, else ``""``. Each of these takes the same
    main-model fallback and cooldown as a transport error, instead of silently replacing the compacted turns."""
    # Some OpenAI-compatible proxies answer HTTP 200 with a blank ``content``, which would be stored as a
    # prefix-only summary with no body (#11978, #11914).
    if not content.strip():
        return "LLM returned empty content"
    if refused:
        return "LLM returned refusal content"
    if reason in PROVIDER_ERROR_FINISH_REASONS:
        return f"LLM returned invalid response (finish_reason={reason})"
    # A capped or aborted reply is PARTIAL: it would also feed every later iterative update, compounding the loss.
    if reason == "length":
        return (f"summary was truncated ({_TRUNCATED_SUMMARY_MARKER}): generation hit the output "
                "token cap and the summary is incomplete")
    return ""


def _field(value: Any, name: str) -> Any:
    return value.get(name) if isinstance(value, dict) else getattr(value, name, None)


def _carries_tool_call(response: Any) -> bool:
    """True when a 200 summary reply carries tool calls, i.e. the model continued the agent's work.

    Typical on local OpenAI-compatible endpoints: the typed tool rows reach a model trained for agent use
    with no ``tools`` declared, and it answers ``finish_reason: "tool_calls"`` with empty content."""
    choices = _field(response, "choices")
    message = _field(choices[0], "message") if isinstance(choices, (list, tuple)) and choices else None
    return bool(_field(message, "tool_calls"))


def reply_error(response: Any, content: str, problem: str) -> RuntimeError:
    """The error an unusable reply raises: its own type when the model answered with a tool call."""
    if not content.strip() and _carries_tool_call(response):
        return SummaryReplyWasToolCall(f"{problem}: the reply was a tool call")
    return RuntimeError(problem)


def summary_route_identity(compressor: Any) -> tuple[str, str, str]:
    """The summary route as configured now: a flat-shape verdict belongs to this identity, not the session."""
    return compressor.summary_model or "", compressor.provider or "", compressor.base_url or ""


def takes_flat_retry(compressor: Any, error: Exception, messages: list[dict[str, Any]]) -> bool:
    """Whether *error* refused the typed shape of *messages*; then the route is marked flat and gets one retry."""
    typed_turns = messages[1:-1]  # between the system and source rows; none on a flat request
    if not typed_turns or not (isinstance(error, SummaryReplyWasToolCall)
                               or classify_api_error(error).reason is FailoverReason.tool_turns_unsupported):
        return False
    _raise_if_stale_attempt(compressor)
    # The route stays flat so later compactions skip the refusal.
    compressor._summary_flat_route = summary_route_identity(compressor)
    logger.warning("Compression summary attempt could not use the role-typed turns (%s); retrying flat.",
                   str(error)[:220])
    return True
