"""Connector-delivered /stop (``interrupt_inbound``) for the relay adapter.

``RelayAdapter`` mixes this in and registers ``on_interrupt`` as the transport's interrupt handler.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any


class RelayInterruptMixin:
    """Stop a turn when the connector asks for it."""

    if TYPE_CHECKING:  # provided by BasePlatformAdapter, which follows in the host's bases
        gateway_runner: Any
        _background_tasks: set[asyncio.Task]

        async def interrupt_session_activity(self, session_key: str, chat_id: str, metadata: Any = None) -> None: ...

    async def on_interrupt(self, session_key: str, chat_id: str) -> None:
        """Bridge a connector-delivered /stop into the per-session interrupt path.

        A running turn this adapter answers is stopped by the /stop core; the hard interrupt also ends
        a foreground approval wait."""
        runner = self.gateway_runner
        state = runner._peek_session_state(session_key) if runner is not None and session_key else None
        source = getattr(state.turn.event, "source", None) if state is not None and state.turn.agent else None
        if source is None or runner._delivery_adapter_for(source) is not self:
            await self.interrupt_session_activity(session_key, chat_id)
            return

        from gateway.session_authority import route_order
        arrival = next(route_order)  # read order of this frame: input read after it stays queued

        async def _stop() -> None:
            from gateway.run import _INTERRUPT_REASON_STOP
            with runner._profile_scope_for_source(source):
                # As /stop: cancel the chat's queued input and stop the authority's claimed turn first.
                await runner._hm_stop_owner_turn(session_key, arrival=arrival)
                await runner._interrupt_and_clear_session(
                    session_key, source, interrupt_reason=_INTERRUPT_REASON_STOP,
                    invalidation_reason="relay_interrupt_inbound")

        # Off the WS reader: the stop awaits sends whose results only that reader delivers.
        task = asyncio.create_task(_stop())
        self._background_tasks.add(task)
        task.add_done_callback(self._background_tasks.discard)
