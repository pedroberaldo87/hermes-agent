"""Running a turn's one-shot post-delivery callback (``BasePlatformAdapter.register_post_delivery_callback``).

Shared by the adapter task that delivered a messaging reply (``_process_message_background``) and the
session authority's drain, which settles every turn no adapter task brackets (``session_ingress``).
"""
import asyncio
import contextlib
import inspect
import logging
from contextvars import ContextVar
from typing import Any, Awaitable, Callable, Iterator

logger = logging.getLogger("gateway.platforms.base")


class DeliveryVerdict:
    """What one reply's sends came to, for the post-delivery callbacks that follow them."""

    def __init__(self) -> None:
        self.incomplete = False  # a failed, partial or cancelled send
        self.final_ids: set[str] = set()  # message ids the reply itself occupies

    def record(self, result: Any) -> None:
        if result is None:
            return
        if not getattr(result, "success", False):
            self.incomplete = True
            return
        raw = getattr(result, "raw_response", None)
        raw = raw if isinstance(raw, dict) else {}
        if raw.get("warnings") or raw.get("partial_overflow"):
            self.incomplete = True  # "success" with part of the text lost (a Discord forum post's chunks)
        ids = [getattr(result, "message_id", None), *(getattr(result, "continuation_message_ids", None) or ()),
               *(raw.get("message_ids") or ())]
        self.final_ids.update(str(mid) for mid in ids if mid)


_delivery_verdict: ContextVar[DeliveryVerdict | None] = ContextVar("delivery_verdict", default=None)


def current_delivery_verdict() -> DeliveryVerdict | None:
    return _delivery_verdict.get()


def withhold_current_delivery() -> None:
    """The current task will not deliver the turn's reply (it may still send a notice)."""
    if (verdict := _delivery_verdict.get()) is not None:
        verdict.incomplete = True


def begin_delivery_verdict() -> DeliveryVerdict:
    """Start a verdict for a task that delivers one reply and then ends."""
    verdict = DeliveryVerdict()
    _delivery_verdict.set(verdict)
    return verdict


@contextlib.contextmanager
def delivery_verdict(verdict: DeliveryVerdict | None = None) -> Iterator[DeliveryVerdict]:
    """A verdict for one reply delivered inside a longer-lived task; pass one back in to reopen it."""
    verdict = verdict or DeliveryVerdict()
    token = _delivery_verdict.set(verdict)
    try:
        yield verdict
    finally:
        _delivery_verdict.reset(token)


def turn_run_generation(event: Any) -> int | None:
    """The run generation stamped on one turn's own event (``_hmwa_prepare_turn``; on authority routes
    ``session_ingress._hand_over_turn_marker`` hands it to the event of the lifecycle that sends the
    reply), or None. Per turn, unlike the adapter's session guard Event, which every turn running
    while one adapter task holds the guard shares."""
    generation = getattr(event, "_hermes_run_generation", None)
    return generation if isinstance(generation, int) and not isinstance(generation, bool) else None


def chain_post_delivery_callbacks(*callbacks: Callable) -> Callable[[], Awaitable[None]]:
    """Async wrapper running ``callbacks`` in order with per-callback exception isolation;
    async so coroutines returned by async hooks are awaited, not dropped."""
    async def _chained() -> None:
        for _cb in callbacks:
            try:
                _result = _cb()
                if inspect.isawaitable(_result):
                    await _result
            except Exception:
                logger.debug("Post-delivery callback failed", exc_info=True)
    return _chained


async def run_post_delivery_callback(callback: Any, timeout: float) -> None:
    """Run *callback* (a no-op when None): bounded, errors swallowed, so a stuck or failing callback
    never holds up the session whose reply it follows."""
    if callable(callback):
        with contextlib.suppress(asyncio.TimeoutError, Exception):
            result = callback()
            if inspect.isawaitable(result):
                await asyncio.wait_for(result, timeout=timeout)
