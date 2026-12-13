import type { SessionInfo } from '@/hermes'
import { filedSource, isMessagingSource } from '@/lib/session-source'
import type { AgentChatOrder } from '@/store/agent-sidebar-preferences'
import type { SidebarOrdering } from '@/store/layout'
import { type SessionDotState, sessionStatusBucket, type SessionStatusBucket, sessionStatusRank } from '@/store/session-dot-state'

import { orderAgentChats, type TurnActivity } from './agent-chat-order'

/** Sort and display use the same timestamp, in epoch seconds. Zero means unknown. */
export function portalRowTime(row: SessionInfo, ordering: SidebarOrdering): number {
  const created = row.started_at || 0

  return ordering === 'created' ? created : row.last_active || created
}

const STATUS_BUCKETS: Record<SessionStatusBucket, true> = {
  draft: true,
  idle: true,
  'needs-input': true,
  unread: true,
  working: true
}

/** Every bucket ticked narrows nothing, so it reads as no status filter at all (HADESK-792). */
export function narrowingStatusFilter(statusFilter: readonly SessionStatusBucket[]): readonly SessionStatusBucket[] {
  const ticked = new Set(statusFilter)

  return Object.keys(STATUS_BUCKETS).every(bucket => ticked.has(bucket as SessionStatusBucket)) ? [] : statusFilter
}

export function hasPortalSessionFilter(
  statusFilter: readonly SessionStatusBucket[],
  showArchived: boolean,
  hideMessaging = false
): boolean {
  return narrowingStatusFilter(statusFilter).length > 0 || showArchived || hideMessaging
}

export function isPortalFilterViewCustomized(
  statusFilter: readonly SessionStatusBucket[],
  showArchived: boolean,
  ordering: SidebarOrdering,
  hideMessaging = false
): boolean {
  return (
    hasPortalSessionFilter(statusFilter, showArchived, hideMessaging) ||
    ordering !== 'updated'
  )
}
function effectiveDotState(
  row: SessionInfo,
  dotStates: Readonly<Record<string, SessionDotState>>
): SessionDotState | undefined {
  return dotStates[row.id] ?? (row.is_running ? 'working' : undefined)
}

/** Narrow sessions by selected status buckets and optional messaging-source exclusion. */
export function filterPortalSessions(
  rows: readonly SessionInfo[],
  statusFilter: readonly SessionStatusBucket[],
  dotStates: Readonly<Record<string, SessionDotState>>,
  hideMessaging = false
): SessionInfo[] {
  const buckets = narrowingStatusFilter(statusFilter)

  if (buckets.length === 0 && !hideMessaging) {
    return [...rows]
  }

  return rows.filter(row => {
    if (hideMessaging && isMessagingSource(filedSource(row))) {
      return false
    }

    return buckets.length === 0 || buckets.includes(sessionStatusBucket(effectiveDotState(row, dotStates)))
  })
}

function sortKeyOf(
  ordering: SidebarOrdering,
  dotStates: Readonly<Record<string, SessionDotState>>
): null | ((row: SessionInfo) => number) {
  switch (ordering) {
    case 'updated':
    case 'created':
      return row => -portalRowTime(row, ordering)

    case 'status':
      return row => sessionStatusRank(effectiveDotState(row, dotStates))

    case 'tokens':
      return row => -((row.input_tokens ?? 0) + (row.output_tokens ?? 0))

    default:
      return null
  }
}

/** Order one agent's (or Pinned's) sessions by the active sort key. An explicit drag arrangement keeps
 *  the legacy overlay in `updated`; views use `sortPortalSessionsForView`.
 *  Unsent drafts (provisional "Untitled chat" rows) are not chats: they lead the list in arrival
 *  order under every sort key, so neither a drag arrangement nor a token/status rank sinks them.
 *  Archived chats reach a list only through a search with the Archived filter off: search still
 *  finds them, but they trail every active match (HADESK-792). In the Archived view every row is
 *  archived, so the order there is the sort key's alone. */
export function sortPortalSessions(
  rows: readonly SessionInfo[],
  ordering: SidebarOrdering,
  dotStates: Readonly<Record<string, SessionDotState>>,
  manualOrder?: AgentChatOrder,
  turnActivity?: TurnActivity
): SessionInfo[] {
  const drafts = rows.filter(row => row.provisional)
  const chats = rows.filter(row => !row.provisional)
  const rank = sortKeyOf(ordering, dotStates)
  const tie = ordering === 'updated' ? 'created' : 'updated'
  // With live turn activity the rows already arrive in the sidebar's turn order (`byChatActivity`),
  // which holds a chat in place while its tools write; `updated` must not re-sort them by last write.
  const keepArrival = ordering === 'updated' && turnActivity !== undefined

  const sorted =
    !rank || (ordering === 'updated' && manualOrder?.ids.length)
      ? orderAgentChats(chats, manualOrder, turnActivity, { keepPositions: ordering === 'manual' })
      : keepArrival
        ? chats
        : chats.sort((a, b) => rank(a) - rank(b) || portalRowTime(b, tie) - portalRowTime(a, tie))

  return [...drafts, ...sorted.filter(row => !row.archived), ...sorted.filter(row => row.archived)]
}

/** Automatic views never receive the saved drag order; Manual keeps it for the next switch back. */
export function sortPortalSessionsForView(
  rows: readonly SessionInfo[],
  ordering: SidebarOrdering,
  dotStates: Readonly<Record<string, SessionDotState>>,
  savedOrder?: AgentChatOrder,
  turnActivity?: TurnActivity
): SessionInfo[] {
  return sortPortalSessions(rows, ordering, dotStates, ordering === 'manual' ? savedOrder : undefined, turnActivity)
}
