"""Carry automation at a compression boundary without opening worker storage."""

from agent.prompt_cache_lifecycle.miss import follow_session_rotation


def parent_keeps_title(agent, old_session_id) -> bool:
    """Whether the title is the parent row's identity and must not move to the compression child.

    A hosted-room member's ``bot_room`` row carries ``Group: <room_id>``: RoomLink admission refuses the
    session without it, and titles are unique, so naming the child would strip it (#173652).
    """
    from agent.agent_init_session import agent_interface
    from agent.conversation_compression import _swallow
    store = agent_interface(agent)
    sessions = store.sessions if store is not None else None
    parent_source = None
    with _swallow('Could not read the parent session source: %s'):
        if sessions is not None:
            record = sessions.get(old_session_id)
            parent_source = record.source if record is not None else None
        else:
            parent_source = (agent._session_db.get_session(old_session_id) or {}).get("source")
    return parent_source == "bot_room"


def carry_compression_automation(agent, old_session_id):
    # In-process state, not a sidecar: the bot-to-bot chain moves on every store (#137027).
    from agent.bot_chain import carry_chain
    carry_chain(old_session_id, agent.session_id)
    from agent.prompt_cache_lifecycle import carry_missed_route
    carry_missed_route(old_session_id, agent.session_id)  # a keep-alive miss ends warming for the conversation
    from agent.prompt_cache_lifecycle.tier import carry_cache_tier
    carry_cache_tier(old_session_id, agent.session_id)  # and a 5m -> 1h upgrade stays
    follow_session_rotation(agent, old_session_id)  # and the chat's miss history, for an agent rebuilt at once
    from agent.runtime_session_store import RuntimeSessionStore
    if isinstance(agent._session_db, RuntimeSessionStore):
        # The owner moved these exact sidecars atomically with child publication.
        return
    from agent.conversation_compression import _swallow
    with _swallow('Could not migrate goal on compression: %s'):
        from hermes_cli.goals import migrate_goal_to_session
        migrate_goal_to_session(old_session_id, agent.session_id, reason='compression')
    with _swallow('Could not migrate heartbeat on compression: %s'):
        from hermes_cli.heartbeat import migrate_heartbeat_to_session
        migrate_heartbeat_to_session(old_session_id, agent.session_id)
    with _swallow('Could not migrate loop on compression: %s'):
        from hermes_cli.loops import migrate_loop_to_session
        migrate_loop_to_session(old_session_id, agent.session_id, reason='compression')
