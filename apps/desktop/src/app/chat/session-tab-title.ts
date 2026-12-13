import { computed } from 'nanostores'

import { routeSessionId, routeSessionOwnerFromHash } from '@/app/routes'
import { sessionCreatedThisRun } from '@/app/session/hooks/use-session-actions/created-this-run'
import { $connectionsRegistry } from '@/store/connection-registry-state'
import { $primaryGatewayRoute } from '@/store/gateway-primary-route'
import { $projectTree } from '@/store/projects'
import {
  $activeSessionId,
  $cronSessions,
  $messagingSessions,
  $selectedStoredSessionId,
  $sessionOwnerHintsVersion,
  $sessionResumeRequest,
  $sessions,
  $unlistedSessionOwnerRows,
  type ActiveSessionStoredIdRotation,
  getSessionOwnerHints,
  sessionMatchesStoredId,
  sessionTitleRowConnection,
  sessionTitleWasCleared
} from '@/store/session'
import type { SessionOwnerRoute } from '@/store/session-request-router'
import { $botChatScopes, $sessionStates } from '@/store/session-states'
import {
  $sessionTabTitleReceipt,
  type RememberedTabTitle,
  rememberedTabTitle,
  rememberTabTitle,
  tabTitleActivity,
  type TabTitleOwner
} from '@/store/session-tab-title-cache'
import type { SessionInfo } from '@/types/hermes'

export const sessionTabTitleSources = [
  $sessions,
  $cronSessions,
  $messagingSessions,
  $unlistedSessionOwnerRows,
  $projectTree,
  $sessionOwnerHintsVersion,
  $sessionTabTitleReceipt,
  $connectionsRegistry,
  $primaryGatewayRoute
]

const $projectSessionRows = computed($projectTree, projects =>
  projects.flatMap(project => [
    ...project.repos.flatMap(repo => repo.groups.flatMap(group => group.sessions)),
    ...(project.previewSessions ?? []),
    ...(project.shelfSessions ?? [])
  ])
)

const ownerProfile = (profile?: string) => profile?.trim() || 'default'

export function rememberSessionTabRotation(previous: string, next: string, owner: TabTitleOwner): void {
  const title = rememberedTabTitle(owner, previous)
  if (title && !rememberedTabTitle(owner, next)) {
    rememberTabTitle(owner, [next], title)
  }
}

function preferTitle(next: RememberedTabTitle, current: RememberedTabTitle | undefined): RememberedTabTitle {
  if (!current) {
    return next
  }
  if (next.named !== current.named) {
    return next.named ? next : current
  }
  if (current.superseded?.includes(next.text) || (current.durable && !next.durable && next.named)) {
    return current
  }
  return preferActiveTitle(next, current)
}

function preferActiveTitle(next: RememberedTabTitle, current: RememberedTabTitle): RememberedTabTitle {
  const sameTip = next.id === current.id
  const segment = sameTip ? Math.max(current.segment, next.segment) : next.segment
  if (sameTip && next.lastActive !== undefined && current.lastActive !== undefined && next.lastActive < current.lastActive) {
    return segment === current.segment ? current : { ...current, segment }
  }
  // A projected tip keeps the root's started_at. Lineage position prevents
  // an older root from taking back the name after the tip goes off-page.
  const newer = sameTip || (
    next.segment === current.segment ? next.startedAt >= current.startedAt : next.segment > current.segment
  )
  return newer ? {
    ...next,
    segment,
    lastActive: next.lastActive ?? (sameTip && next.text === current.text ? current.lastActive : undefined),
    superseded: current.superseded ?? next.superseded
  } : current
}

function isNewer(row: SessionInfo, current: SessionInfo | undefined): boolean {
  if (!current) {
    return true
  }
  if (row.id !== current.id) {
    if (sessionMatchesStoredId(row, current.id)) {
      return true
    }
    if (sessionMatchesStoredId(current, row.id)) {
      return false
    }
  }
  return row.started_at > current.started_at
}

function isNewerTitle(row: SessionInfo, current: SessionInfo | undefined): boolean {
  // Recents and Projects expose the same persisted activity for a tip. It
  // distinguishes snapshots with different activity, not renames at a tie.
  if (current && row.id === current.id && row.title_source !== 'derived' && current.title_source !== 'derived') {
    const nextActivity = tabTitleActivity(row.last_active)
    const currentActivity = tabTitleActivity(current.last_active)
    if (nextActivity !== undefined && currentActivity !== undefined && nextActivity !== currentActivity) {
      return nextActivity > currentActivity
    }
  }
  return isNewer(row, current)
}

export interface SessionTabTitle {
  draft: boolean
  owner?: TabTitleOwner
  row?: SessionInfo
  text?: string
}

export const $workspaceTabRuntimeOwner = computed(
  [$activeSessionId, $selectedStoredSessionId, $sessionStates],
  (runtimeId, id, states) => {
    const runtime = runtimeId ? states[runtimeId] : undefined
    return runtime?.storedSessionId === id ? runtime?.owner : undefined
  }
)

let workspace: { id: string; owner?: TabTitleOwner } | undefined
let workspaceRotation: (ActiveSessionStoredIdRotation & { owner: TabTitleOwner }) | undefined

export function rememberWorkspaceTabRotation(rotation: ActiveSessionStoredIdRotation | null): void {
  // Route-follow clears the proof just before adopting the new selected id.
  if (rotation && workspace?.owner && workspace.id === rotation.previousStoredSessionId &&
      $selectedStoredSessionId.get() === workspace.id && $activeSessionId.get() === rotation.runtimeSessionId) {
    rememberSessionTabRotation(workspace.id, rotation.nextStoredSessionId, workspace.owner)
    workspaceRotation = { ...rotation, owner: workspace.owner }
  }
}

export function workspaceSessionTabTitle(id: string | null): SessionTabTitle {
  if (!id) {
    workspace = undefined
    workspaceRotation = undefined
    return { draft: true }
  }

  const request = $sessionResumeRequest.get()
  const hash = typeof window === 'undefined' ? '' : window.location.hash
  const urlOwner = routeSessionId(hash.replace(/^#/, '')) === id ? routeSessionOwnerFromHash(hash) : undefined
  const route = urlOwner ?? (request?.sessionId === id ? request.ownerRoute : undefined) ??
    $workspaceTabRuntimeOwner.get() ?? $botChatScopes.get()[id]?.ownerRoute
  const rotation = workspaceRotation
  const followedRotation = rotation && id === rotation.nextStoredSessionId && $activeSessionId.get() === rotation.runtimeSessionId
  const previousOwner = followedRotation ? rotation.owner : workspace?.id === id ? workspace.owner : undefined
  if (rotation && id !== rotation.previousStoredSessionId) {
    workspaceRotation = undefined
  }
  const resolved = resolveSessionTabTitle(id, route ?? undefined, previousOwner)
  workspace = { id, owner: resolved.owner }
  return resolved
}

function resolveTitleOwner(
  rows: readonly SessionInfo[],
  hints: ReturnType<typeof getSessionOwnerHints>,
  route?: SessionOwnerRoute | string,
  previousOwner?: TabTitleOwner
): TabTitleOwner | undefined {
  const explicit = typeof route === 'object' ? route : undefined
  const profile = typeof route === 'string' ? ownerProfile(route) : undefined
  const hint = hints.length === 1 && (!profile || ownerProfile(hints[0].targetProfile ?? hints[0].profile) === profile)
    ? hints[0]
    : undefined
  const routed = explicit ?? hint
  const owner = routed?.connectionId
    ? { connectionId: routed.connectionId, profile: ownerProfile(routed.targetProfile ?? routed.profile) }
    : previousOwner
  if (owner || hints.length > 1) {
    return owner
  }
  return uniqueTitleOwner(rows, profile)
}

function uniqueTitleOwner(rows: readonly SessionInfo[], profile?: string): TabTitleOwner | undefined {
  const owners = new Map<string, TabTitleOwner>()
  for (const row of rows) {
    const connectionId = sessionTitleRowConnection(row)
    const rowProfile = ownerProfile(row.profile)
    if (connectionId && (!profile || rowProfile === profile)) {
      owners.set(JSON.stringify([connectionId, rowProfile]), { connectionId, profile: rowProfile })
    }
  }
  return owners.size === 1 ? owners.values().next().value : undefined
}

function collectTitleRows(id: string, rows: readonly SessionInfo[], isDraft: (row: SessionInfo) => boolean) {
  const aliases = new Set([id])
  let row: SessionInfo | undefined
  let named: SessionInfo | undefined
  let preview: SessionInfo | undefined
  let cleared: SessionInfo | undefined

  for (const candidate of rows) {
    if (isDraft(candidate)) {
      continue
    }
    aliases.add(candidate.id)
    if (candidate._lineage_root_id) {
      aliases.add(candidate._lineage_root_id)
    }
    candidate._lineage_ids?.forEach(alias => aliases.add(alias))
    if (isNewer(candidate, row)) {
      row = candidate
    }
    if (candidate.title?.trim() && isNewerTitle(candidate, named)) {
      named = candidate
    }
    if (sessionTitleWasCleared(candidate) && isNewer(candidate, cleared)) {
      cleared = candidate
    }
    if (candidate.preview?.trim() && isNewer(candidate, preview)) {
      preview = candidate
    }
  }
  return { aliases, cleared, named, preview, row }
}

function titleDraftPredicate(unlisted: readonly SessionInfo[]) {
  return (row: SessionInfo) => Boolean(row.provisional || (
    (unlisted.includes(row) || sessionCreatedThisRun(row.id)) &&
    !row.hidden && row.message_count === 0 && !row.title?.trim() && !row.preview?.trim()
  ))
}

function bestRememberedTitle(
  owner: TabTitleOwner,
  owned: readonly SessionInfo[],
  candidates: ReturnType<typeof collectTitleRows>
) {
  const { aliases } = candidates
  let best: RememberedTabTitle | undefined
  for (const alias of aliases) {
    const cached = rememberedTabTitle(owner, alias)
    if (cached) {
      best = preferTitle(cached, best)
    }
  }
  const fresh = currentTitleReceipt(owned, candidates, best)
  if (fresh) {
    best = preferTitle(fresh, best)
  }
  if (best) {
    rememberTabTitle(owner, aliases, best)
  }
  return best
}

function currentTitleReceipt(
  owned: readonly SessionInfo[],
  { cleared, named, row }: ReturnType<typeof collectTitleRows>,
  best: RememberedTabTitle | undefined
): RememberedTabTitle | undefined {
  const explicitClear = cleared && (!named || cleared.id === named.id || isNewer(cleared, named))
  const confirmedName = named?.title_source !== 'derived' ? named : undefined
  const current = explicitClear ? cleared : confirmedName ?? (!best ? row : undefined)
  if (!current) {
    return undefined
  }
  return {
    id: current.id,
    named: Boolean(explicitClear || confirmedName),
    segment: Math.max(0, current._lineage_ids?.indexOf(current.id) ?? 0),
    startedAt: current.started_at ?? 0,
    lastActive: !explicitClear && confirmedName && owned.includes(confirmedName)
      ? tabTitleActivity(confirmedName.last_active) : undefined,
    text: (explicitClear ? '' : confirmedName?.title?.trim()) || '',
    durable: Boolean(explicitClear || confirmedName)
  }
}

/** Resolve only within the tab's owner, then remember a confirmed caption under
 * its compression aliases. List gaps and provisional rows are not title updates.
 * The caller may pass the previously resolved owner of the SAME open surface,
 * so a list refresh cannot silently reassign a legacy tab to another machine. */
export function resolveSessionTabTitle(
  id: string,
  route?: SessionOwnerRoute | string,
  previousOwner?: TabTitleOwner
): SessionTabTitle {
  const matches = (row: SessionInfo) => sessionMatchesStoredId(row, id)
  const listed = [$sessions.get(), $cronSessions.get(), $messagingSessions.get(), $projectSessionRows.get()]
    .flatMap(rows => rows.filter(matches))
  const unlisted = $unlistedSessionOwnerRows.get().filter(matches)
  const allRows = [...listed, ...unlisted]
  const hints = getSessionOwnerHints(id)
  const owner = resolveTitleOwner(allRows, hints, route, previousOwner)
  if (!owner) {
    return { draft: false }
  }
  const owns = (row: SessionInfo) =>
    sessionTitleRowConnection(row) === owner.connectionId && ownerProfile(row.profile) === owner.profile
  // Filter before shadowing stubs: an equal id on another machine is not a
  // promotion of this machine's draft. Hidden stored chats can be unlisted.
  const owned = listed.filter(owns)
  const rows = [...owned, ...unlisted.filter(row => owns(row) && !owned.some(listedRow => listedRow.id === row.id))]
  const isDraft = titleDraftPredicate(unlisted)
  const candidates = collectTitleRows(id, rows, isDraft)
  const { named, preview, row } = candidates
  const best = bestRememberedTitle(owner, owned, candidates)
  // Composer text is keyed by bare id. Do not display it for either twin.
  const draft = !best && rows.some(isDraft) && allRows.every(owns) && hints.every(hint =>
    hint.connectionId === owner.connectionId && ownerProfile(hint.targetProfile ?? hint.profile) === owner.profile
  )
  const derived = !best?.named && named?.title_source === 'derived' ? named.title?.trim() : undefined
  return { draft, owner, row, text: best?.text || derived || preview?.preview?.trim() }
}
