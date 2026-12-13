import { getSessionMutationSnapshot } from '@/api/sessions'
import { translateNow } from '@/i18n'
import { notify } from '@/store/notifications'

import { takeSessionDraft } from './composer'
import { getQueuedPrompts } from './composer-queue'
import { $connectionsRegistry } from './connection-registry-state'
import { $fleetRoster, agentBackendProfile } from './fleet-roster'
import { $profilesByConnection } from './profile'
import { $activeSessionId, $selectedStoredSessionId, portalOpenEvidence } from './session'
import { $focusedTreePaneId } from './session-focus'
import { currentUserSessionOpen } from './session-open-intent'
import type { SessionProfileRoute } from './session-request-router'
import { reopenUnownedPortalRow, sessionOwnerOpenable } from './session-states'

/** The user's open of a chat: `sessionOwnerOpenable`, telling them why when it refuses. */
export function canOpenSessionOwner(
  storedSessionId: string, owner?: SessionProfileRoute, recovery?: 'preview' | 'confirmed-unbound-main'
): boolean {
  if (sessionOwnerOpenable(storedSessionId, owner, recovery === 'confirmed-unbound-main')) {
    return true
  }

  if (owner && recovery === 'preview' && cleanPortalRow(storedSessionId, owner, false)) {return true}

  reportSessionOwnerConflict()
  return false
}

function cleanPortalRow(id: string, owner: SessionProfileRoute, commit: boolean): boolean {
  const draft = takeSessionDraft(id)
  return !draft.text && !draft.attachments.length && !getQueuedPrompts(id).length &&
    reopenUnownedPortalRow(id, owner, commit)
}

function portalRecoveryTargets(
  registry: NonNullable<ReturnType<typeof $connectionsRegistry.get>>,
  roster: ReturnType<typeof $fleetRoster.get>,
  profiles: ReturnType<typeof $profilesByConnection.get>,
  owner: SessionProfileRoute
): SessionProfileRoute[] | undefined {
  const targets: SessionProfileRoute[] = []
  for (const { id: connectionId } of registry.connections) {
    const names = new Set([owner.profile])
    for (const agent of roster?.agents ?? []) {
      if (agent.connectionId === connectionId) {names.add(agent.profile)}
    }
    for (const profile of profiles.get(connectionId) ?? []) {names.add(profile.name)}
    for (const profile of names) {
      const route = { connectionId, profile }
      if (!connectionId || !profile || agentBackendProfile(route) !== profile) {return}
      targets.push(route)
    }
  }
  return targets
}

/** Pagination and successful text searches say nothing about the absence of a twin.
 * Only an explicit attempt to reclaim a missing-owner key pays for exact, read-only
 * lookups. No transcript, cached sidebar row or session mutation is involved. */
export async function confirmPortalRecovery(
  id: string, owner: SessionProfileRoute, stillWanted: () => boolean, open: () => void
): Promise<void> {
  const registry = $connectionsRegistry.get()
  const roster = $fleetRoster.get()
  const profiles = $profilesByConnection.get()
  if (!registry || registry.connections.length < 2 || !cleanPortalRow(id, owner, false)) {return}
  const revision = portalOpenEvidence().revision
  const intent = currentUserSessionOpen()
  const pane = $focusedTreePaneId.get()
  const selected = $selectedStoredSessionId.get()
  const active = $activeSessionId.get()
  const targets = portalRecoveryTargets(registry, roster, profiles, owner)
  const chosen = (route: SessionProfileRoute) => route.connectionId === owner.connectionId && route.profile === owner.profile
  if (targets?.filter(chosen).length !== 1) {return}
  let unique: boolean
  try {
    const answers = await Promise.all(targets.map(route => getSessionMutationSnapshot(id, route)))
    unique = answers.every((answer, i) => answer.session_id === id && answer.exists === chosen(targets[i]!))
  } catch {
    unique = false
  }
  // Never let a late answer clear quarantine or replace a newer selection.
  if (!stillWanted() || currentUserSessionOpen() !== intent || portalOpenEvidence().revision !== revision ||
      pane !== $focusedTreePaneId.get() || selected !== $selectedStoredSessionId.get() || active !== $activeSessionId.get() ||
      registry !== $connectionsRegistry.get() || roster !== $fleetRoster.get() || profiles !== $profilesByConnection.get()) {return}
  if (unique && cleanPortalRow(id, owner, true)) {open()}
  else {reportSessionOwnerConflict()}
}

export function reportSessionOwnerConflict(): void {
  notify({
    kind: 'error',
    title: translateNow('desktop.sessionOwnerConflictTitle'),
    message: translateNow('desktop.sessionOwnerConflictBody')
  })
}
