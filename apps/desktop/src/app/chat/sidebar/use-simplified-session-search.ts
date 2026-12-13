import { useStore } from '@nanostores/react'
import { useLayoutEffect, useState } from 'react'

import { capabilityScoped, getApiRequestConnection, hermesApi } from '@/api/client'
import type { SessionInfo, SessionSearchResponse } from '@/hermes'
import { CANONICAL_CHAT_TITLE } from '@/plugins/hermes-bots/canonical-chat'
import { $fleetRoster } from '@/store/fleet-roster'
import { $profiles } from '@/store/profile'
import { beginPortalSearch } from '@/store/session'

import { searchResultToSession } from './search-result-to-session'
import { sessionRowKey, useAmbientOwnerConnectionId } from './simplified-session-identity'
import { useSimplifiedOwner } from './use-simplified-agents'

interface SearchScope {
  connectionId?: string
  profile: string
}

// Worker runs the sidebar never lists (Kanban tasks, one-shot calls, delegated subagents, tool
// runs) are not chats to find. The server caps hits per agent, so leaving them in lets their
// message text take every slot and push real chats (title matches included) out of the answer.
// Routine runs stay searchable on purpose: the agent list shows them only while searching.
const SEARCH_EXCLUDED_SOURCES = encodeURIComponent(['kanban', 'oneshot', 'subagent', 'tool'].join(','))

/** Only v2 searches the union of agents; classic keeps its existing search contract. */
export function useSimplifiedSessionSearch(query: string) {
  const profiles = useStore($profiles)
  const roster = useStore($fleetRoster)
  const owner = useSimplifiedOwner()
  const [state, setState] = useState({
    rows: [] as SessionInfo[],
    // Activity each hit explicitly reported, by row key; excludes the mapper's start-time/clock fallback.
    reportedActivity: new Map<string, number>(),
    pending: false,
    failed: false,
    // Some scope did not answer; the rest did. Not an error to show, but the hits are not exhaustive.
    partial: false
  })
  // An untagged capability scope rides the ambient request; this is the connection that request
  // actually lands on. The same backend reached through an explicit `local` pin (a profile row's
  // scope, a roster agent's `connectionId`) must not be searched a second time: both answers would
  // be the same chats, and the duplicate rows then shared one stored id across two owner tags
  // (HADESK-608). One canonical owner per (machine, profile).
  const ambientConnection =
    useAmbientOwnerConnectionId() ?? owner ?? roster?.primaryConnectionId ?? undefined
  const scopes = new Map<string, SearchScope>()

  const addScope = (connectionId: string | undefined, profile: string) => {
    const pinned = (connectionId ?? '').trim()
    const scope = pinned ? { connectionId: pinned, profile } : { profile }
    const key = JSON.stringify([pinned || ambientConnection || '', profile])

    if (!scopes.has(key)) {
      scopes.set(key, scope)
    }
  }

  // Skip offline, signed-out, and connect-on-demand sources (sleeping Cloud machines, undialed
  // SSH hosts, deferred local backends): querying them wakes sleeping machines or rejects every
  // keystroke while working scopes still return results.
  const skippedSources = new Set(
    (roster?.sources ?? [])
      .filter(
        source =>
          source.reachable === false || source.needsSignIn === true || source.error === 'connect-on-demand'
      )
      .map(source => source.connectionId)
  )

  const ownerConnection = (owner ?? '').trim() || ambientConnection || ''
  const rosterAgentsForOwner = new Map(
    (roster?.agents ?? [])
      .filter(agent => agent.connectionId === ownerConnection)
      .map(agent => [agent.profile, agent])
  )

  if (!ownerConnection || !skippedSources.has(ownerConnection)) {
    for (const p of profiles) {
      const rosterAgent = rosterAgentsForOwner.get(p.name)

      if (rosterAgent?.reachable === false) {
        continue
      }

      addScope(owner ?? undefined, rosterAgent?.targetProfile || p.name)
    }
  }

  for (const agent of roster?.agents ?? []) {
    if (agent.reachable === false || skippedSources.has(agent.connectionId)) {
      continue
    }

    addScope(agent.connectionId, agent.targetProfile || agent.profile)
  }

  const scopeKey = JSON.stringify([...scopes.values()])
  // Withdraw the preceding query's evidence before a click can reach the new list.
  useLayoutEffect(() => {
    let cancelled = false
    setState({ rows: [], reportedActivity: new Map(), pending: Boolean(query), failed: false, partial: false })

    if (!query) {
      return
    }

    const targets: SearchScope[] = JSON.parse(scopeKey)
    const search = beginPortalSearch()
    // Stamped once: a connection switch mid-flight must not relabel rows that answer the old one.
    const ambientStamp = getApiRequestConnection() ?? undefined

    const timer = window.setTimeout(async () => {
      const results = await Promise.allSettled(
        targets.map(async scope => {
          const response = await hermesApi<SessionSearchResponse>({
            ...capabilityScoped(scope),
            path: `/api/sessions/search?q=${encodeURIComponent(query)}&profile=${encodeURIComponent(scope.profile)}&exclude_sources=${SEARCH_EXCLUDED_SOURCES}`
          })

          // Tag the row with the owner its actions must route to. A scope that resolves to the
          // ambient machine keeps the ambient stamp the loaded list uses (null stays bare), so a
          // search hit for an already-loaded chat collapses onto that row instead of appearing as a
          // second, owner-conflicting twin. The backend's own `profile` wins over the requested one:
          // gateways that resolve a profile alias report the profile that actually served the hit.
          const sameMachine = ((scope.connectionId ?? '').trim() || ambientConnection || '') === (ambientConnection || '')
          const connectionId = sameMachine ? ambientStamp : scope.connectionId

          // Canonical chats have their own row and opening flow; never expose ordinary session actions.
          return response.results
            .filter(hit => hit.title !== CANONICAL_CHAT_TITLE)
            .map(hit => ({
              connectionId,
              profile: (hit.profile ?? '').trim() || scope.profile,
              // An undated result is not a chat created at the instant of this search.
              row: searchResultToSession({ ...hit, session_started: hit.session_started ?? 0 }),
              reported: hit.last_active
            }))
        })
      )

      if (!cancelled) {
        const hits = results.flatMap(result => (result.status === 'fulfilled' ? result.value : []))
        const rows = new Map<string, SessionInfo>()
        const reportedActivity = new Map<string, number>()

        for (const { connectionId, profile, row, reported } of hits) {
          const owned: SessionInfo = {
            ...row,
            connection_id: connectionId,
            profile
          }
          const key = sessionRowKey(owned)

          if (!rows.has(key)) {
            rows.set(key, owned)

            if (typeof reported === 'number' && Number.isFinite(reported)) {
              reportedActivity.set(key, reported)
            }
          }
        }

        // A partial answer is not authoritative for the offline scope, so only a full one is published as answered.
        const anyRejected = results.some(result => result.status === 'rejected')
        const matches = [...rows.values()]

        const answered = anyRejected
          ? undefined
          : new Set(targets.map(scope => scope.connectionId ?? ambientStamp ?? ''))

        search.publish(matches, answered)

        setState({
          rows: matches,
          reportedActivity,
          pending: false,
          failed: results.length > 0 && results.every(result => result.status === 'rejected'),
          partial: anyRejected
        })
      }
    }, 200)

    return () => {
      cancelled = true
      search.dispose()
      window.clearTimeout(timer)
    }
  }, [ambientConnection, query, scopeKey])

  // A recents refresh does not replace a search-only hit for an unchanged query.
  function saveUnread(row: SessionInfo, unread: boolean) {
    const key = sessionRowKey(row)
    setState(current => {
      const index = current.rows.findIndex(hit => sessionRowKey(hit) === key)

      return index < 0 ? current : { ...current, rows: current.rows.with(index, { ...current.rows[index], unread }) }
    })
  }

  return { ...state, saveUnread }
}
