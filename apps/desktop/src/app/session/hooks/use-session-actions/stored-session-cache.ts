import { isMessagingSource, normalizeSessionSource } from '@/lib/session-source'
import { normalizeProfileKey } from '@/store/profile'
import { allProjectTreeSessions } from '@/store/project-tree'
import {
  $cronSessions, $messagingSessions, $sessions, ownerLookupSessionRows, sessionMatchesStoredId,
  sessionTitleRowConnection, sessionTitleWasCleared, setCronSessions, setMessagingSessions, setSessions,
  setUnlistedSessionOwnerRows
} from '@/store/session'
import {
  $removedSessionIds, type SessionTombstoneGenerationSnapshot, tombstoneLifecycleChanged
} from '@/store/session-removal'
import type { SessionInfo } from '@/types/hermes'

export type ListedSessionSlice = 'cron' | 'messaging' | 'sessions'

export function listedSliceTarget(session: SessionInfo): ListedSessionSlice {
  return isMessagingSource(session.source)
    ? 'messaging'
    : normalizeSessionSource(session.source) === 'cron'
      ? 'cron'
      : 'sessions'
}

function resolvedConversationMatcher(session: SessionInfo, storedSessionId: string) {
  const lineage = session._lineage_root_id ?? session.id
  return (existing: SessionInfo) =>
    sessionTitleRowConnection(existing) === sessionTitleRowConnection(session) &&
    (normalizeProfileKey(existing.profile) === normalizeProfileKey(session.profile) ||
      (!existing.profile?.trim() && !existing.connection_id?.trim() && !session.connection_id?.trim())) &&
    (sessionMatchesStoredId(existing, storedSessionId) || sessionMatchesStoredId(existing, session.id) ||
      sessionMatchesStoredId(session, existing.id) || (existing._lineage_root_id ?? existing.id) === lineage)
}

function mergeConfirmedListFields(session: SessionInfo, current: SessionInfo): SessionInfo {
  return {
    ...session,
    ...(current.title?.trim() ? { title: current.title, title_source: current.title_source } : {}),
    ...(typeof current.pinned === 'boolean' ? { pinned: current.pinned } : {}),
    _lineage_root_id: session._lineage_root_id ?? current._lineage_root_id,
    _lineage_ids: session._lineage_ids ?? current._lineage_ids
  }
}

export function upsertResolvedSession(
  session: SessionInfo,
  storedSessionId: string,
  tombstoneGenerationsAtRequestStart: SessionTombstoneGenerationSnapshot
): SessionInfo {
  // Exact-id lookup intentionally resolves internal delegate children so a
  // watch tile can open them. They are not ordinary user conversations,
  // though, and the authoritative list endpoints omit them; caching one here
  // would bypass that boundary and leak it into the Sessions sidebar.
  if (session.is_internal_child) {
    return session
  }

  const sameConversation = resolvedConversationMatcher(session, storedSessionId)
  const current = preferredStoredRow(
    [...ownerLookupSessionRows(), ...allProjectTreeSessions()].filter(sameConversation), session.id
  )
  const removed = $removedSessionIds.get()
  const identities = [
    storedSessionId, session.id, session._lineage_root_id, ...(session._lineage_ids ?? []),
    current?.id, current?._lineage_root_id, ...(current?._lineage_ids ?? [])
  ]

  // A direct by-id resolve may have started just before an archive/delete
  // (#85163: the archive row click's bubbled resume raced the tombstone).
  // A stale response must not undo the optimistic eviction while the mutation's
  // tombstone is active, after the tombstone was already present at request
  // start, or after an add → remove ABA cycle made membership look unchanged.
  // Check every identity lineage-aware lookups use. This suppresses only the
  // sidebar-cache upsert: the resolved row is still returned so an explicit
  // resume-by-id can open archived history, and a later request after a
  // settled rollback can publish normally.
  if (
    session.archived ||
    identities.some(id => (id ? removed.has(id) : false)) ||
    tombstoneLifecycleChanged(tombstoneGenerationsAtRequestStart, identities)
  ) {
    return session
  }

  // Exact-id may answer with a sealed segment while the list already knows
  // its live successor. A segment lookup is not a new list.
  if (current && current.id !== session.id && sessionMatchesStoredId(current, session.id)) {
    return current
  }

  if (current?.id === session.id && !current.provisional) {
    if (sessionTitleWasCleared(current)) {
      return current
    }
    session = mergeConfirmedListFields(session, current)
  }

  // A hidden row (canonical Bot Chat, room plumbing) is unlisted by design:
  // inserting it into $sessions paints a sidebar row until the next refresh,
  // and the keep-list then holds it there (#113273). Park it on the off-list
  // owner atom the draft stubs ride — owner resolution still finds it via
  // ownerLookupSessionRows, the sidebar never does.
  if (session.hidden) {
    setUnlistedSessionOwnerRows(prev => [
      session,
      ...prev.filter(existing => !sameConversation(existing))
    ])

    return session
  }

  const prepend = (prev: SessionInfo[]) => [session, ...prev.filter(existing => !sameConversation(existing))]

  // A resolve can observe a source move (cross-room /resume rewrites the row to
  // source='matrix', #113827): the row belongs to its current slice, and the
  // stale copy in every other slice must go or the session shows twice.
  // Identity-stable when nothing matched — every sidebar memo keys on these
  // arrays, and a resolve runs on each row open.
  const evict = (prev: SessionInfo[]) =>
    prev.some(sameConversation) ? prev.filter(existing => !sameConversation(existing)) : prev

  const target = listedSliceTarget(session)

  setSessions(target === 'sessions' ? prepend : evict)
  setMessagingSessions(target === 'messaging' ? prepend : evict)
  setCronSessions(target === 'cron' ? prepend : evict)
  return session
}

export function cachedStoredRows(storedSessionId: string): SessionInfo[] {
  return [
    ...$sessions.get(),
    ...$cronSessions.get(),
    ...$messagingSessions.get(),
    ...allProjectTreeSessions()
  ].filter(session => sessionMatchesStoredId(session, storedSessionId))
}

// Prefer a self-describing copy over an ownerless legacy Recents duplicate.
export function cachedSessionRow(storedSessionId: string): SessionInfo | undefined {
  const candidates = cachedStoredRows(storedSessionId)
  return (
    candidates.find(session => session.connection_id?.trim()) ??
    candidates.find(session => session.profile?.trim()) ??
    candidates[0]
  )
}

export function preferredStoredRow(rows: readonly SessionInfo[], requestedId: string): SessionInfo | undefined {
  let best: SessionInfo | undefined
  for (const row of rows) {
    if (!best || (row.id !== best.id && sessionMatchesStoredId(row, best.id)) ||
      (row.id === best.id && (
        (row._lineage_ids?.includes(requestedId) && !best._lineage_ids?.includes(requestedId)) ||
        (!best.provisional && !best.title?.trim() && row.title?.trim() && !best._lineage_ids?.length)
      ))) {
      best = row
    }
  }
  return best
}
