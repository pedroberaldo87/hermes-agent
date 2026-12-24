"""Skill write-origin provenance: a ContextVar separating unattended skill writes (review fork, subagent, cron)
from foreground user-directed writes (the curator manages skills an unattended writer created; skills a user
asked for in a conversation belong to the user). run_agent.py binds the origin before each tool loop, mirroring
AIAgent._memory_write_origin: ``token = set_current_write_origin(...)`` / ``reset_current_write_origin(token)``."""

import contextvars

_write_origin: contextvars.ContextVar[str] = contextvars.ContextVar("skill_write_origin", default="foreground")
BACKGROUND_REVIEW = "background_review"  # sentinel used by run_agent._spawn_background_review


def set_current_write_origin(origin: str) -> contextvars.Token[str]:
    return _write_origin.set(origin or "foreground")


def reset_current_write_origin(token: contextvars.Token[str]) -> None:
    _write_origin.reset(token)


def get_current_write_origin() -> str:
    """"background_review" for the review fork, "subagent"/"cron" for those sessions, else the
    foreground value ("foreground"/"assistant_tool")."""
    return _write_origin.get()


def is_background_review() -> bool:
    return get_current_write_origin() == BACKGROUND_REVIEW


# Sessions whose agent platform doubles as their write origin: nobody is there to ask for a skill.
UNATTENDED_PLATFORMS = ("subagent", "cron")


def is_unattended_writer() -> bool:
    """Whether a skill created now is the agent's own (curator-managed) rather than the user's.
    Provenance only: edit/delete guards stay on ``is_background_review()``."""
    return is_background_review() or get_current_write_origin() in UNATTENDED_PLATFORMS


# Attendedness is orthogonal to origin: an explicit ``/refine`` fork IS a background review (every
# curator / skill-ledger / approval guard keyed on ``is_background_review()`` must still apply), but a
# user asked for it, so the unattended-only memory delete gate (#105921) does not.
_review_attended: contextvars.ContextVar[bool] = contextvars.ContextVar("review_attended", default=False)


def set_review_attended(attended: bool) -> contextvars.Token[bool]:
    return _review_attended.set(bool(attended))


def reset_review_attended(token: contextvars.Token[bool]) -> None:
    _review_attended.reset(token)


def is_unattended_review() -> bool:
    return is_background_review() and not _review_attended.get()
