"""Current-message header of an observed Telegram group turn in a chat that also dispatches messages
not addressed to the bot."""

from __future__ import annotations

from typing import Optional

# Must match the framing line of TelegramAdapter._telegram_group_observe_channel_prompt.
_UNADDRESSED_PROMPT_MARKER = "whether or not they are addressed to you"
_UNADDRESSED_MESSAGE_HEADER = "[Current message - it may not be addressed to you; use the observed context only if it asks for it]"


def unaddressed_message_header(channel_prompt: Optional[str]) -> Optional[str]:
    """The neutral header for such a chat, or ``None`` to keep the addressed one."""
    return _UNADDRESSED_MESSAGE_HEADER if _UNADDRESSED_PROMPT_MARKER in (channel_prompt or "") else None
