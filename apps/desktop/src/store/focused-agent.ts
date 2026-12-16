/**
 * THE AGENT A PLUGIN IS USED FOR — the one derivation behind every host door that names "the current
 * agent" (`host.state.profile`, `focusedSessionOwner`, `focusedSessionProfile`) and the scope of a
 * plugin's own backend calls (`ctx.rest`, `ctx.socket`). ENGINEERING.md § Plugin scoping.
 *
 * `$activeGatewayProfile` is not it: that atom answers which backend the window's socket is homed on,
 * and one multiplexed backend serves every agent, so opening another agent's chat does not move it.
 * This follows the chat on screen instead — the focused stored session's owner hint or its
 * connection-qualified list row — and for a draft, the agent its Send goes to (the draft route, or the
 * profile `pinNewChatProfile` pinned while the window's socket is still on the previous agent). Only
 * with neither does it fall back to the window's own agent.
 *
 * A PAGE in front (a plugin route such as Kanban shown in the workspace pane, or a page tile) is not a
 * chat: it falls back to the window's own agent instead of the last chat the workspace pane held. And
 * a plugin's own backend calls always ride the window's machine (`$pluginAgentOwner`): the agent of
 * the chat on screen is kept only when that chat lives on the same machine. Otherwise a chat from
 * another machine in the first tab sent Kanban to that machine's board while its cache stayed keyed
 * by the window's connection, so the board flipped between the two machines.
 */

import { computed } from 'nanostores'

import { setPluginRequestOwner } from '@/api/plugins'
import { $workspaceIsPage } from '@/app/routes'
import { findGroup } from '@/components/pane-shell/tree/model'
import { $activeTreeGroup, $layoutTree } from '@/components/pane-shell/tree/store'

import {
  $activeGatewayProfile,
  $newChatConnectionId,
  $newChatProfile,
  $newChatRoute,
  normalizeProfileKey,
  resolveNewChatOwnerRoute
} from './profile'
import { ROUTE_TILE_PREFIX } from './route-tiles'
import {
  $connection,
  $sessionOwnerHintsVersion,
  $sessions,
  getSessionOwnerHints,
  rememberedSessionProfile,
  sessionMatchesStoredId
} from './session'
import { $focusedStoredSessionId, $focusedTreePaneId } from './session-focus'

export interface FocusedAgentOwner {
  connectionId: string
  profile: string
}

type WindowConnection = ReturnType<typeof $connection.get>

/** The machine the window is set to: its registry connection, `local` for the local pool. */
const windowConnectionId = (connection: WindowConnection): string =>
  String(connection?.connectionId || (connection?.mode === 'local' ? 'local' : '')).trim()

/** True while a page, not a chat, is in front: the workspace pane showing a page route, or a page
 *  tile fronting its zone. Chrome focus (sessions list, Files, Terminal) does not count. */
const $pageInFront = computed(
  [$focusedTreePaneId, $workspaceIsPage, $activeTreeGroup, $layoutTree],
  (focusedPane, workspaceIsPage, groupId, tree) => {
    const activePane = groupId && tree ? findGroup(tree, groupId)?.active : undefined

    // Fronting a page clears the active group (`revealWorkspacePane`), so no focused pane also
    // means the workspace pane, and the page it shows, is what is on screen.
    const workspaceInFront = !focusedPane || focusedPane === 'workspace'

    return (workspaceInFront && workspaceIsPage) || Boolean(activePane?.startsWith(`${ROUTE_TILE_PREFIX}:`))
  }
)

/**
 * Connection-qualified owner of the focused chat. Recomputes when an owner hint lands
 * (`$sessionOwnerHintsVersion`): a chat opened from another agent's card is focused before its
 * session's hint is written, and a value read before that must not stick. Ambiguous or unresolved
 * focused ids fail closed with null.
 */
export const $focusedAgentOwner = computed(
  [
    $focusedStoredSessionId,
    $sessions,
    $sessionOwnerHintsVersion,
    $newChatRoute,
    $newChatProfile,
    $newChatConnectionId,
    $activeGatewayProfile,
    $connection,
    $pageInFront
  ],
  (
    focused,
    sessions,
    _hintsVersion,
    _route,
    pinned,
    _pinnedConnection,
    activeProfile,
    connection,
    pageInFront
  ): FocusedAgentOwner | null => {
    if (pageInFront) {
      const connectionId = windowConnectionId(connection)

      return connectionId ? { connectionId, profile: normalizeProfileKey(activeProfile) } : null
    }

    if (!focused) {
      return draftOwner(pinned, activeProfile, connection)
    }

    const hints = getSessionOwnerHints(focused)

    if (hints.length === 1) {
      return { connectionId: hints[0].connectionId, profile: normalizeProfileKey(hints[0].profile) }
    }

    if (hints.length > 1) {
      return null
    }

    const owners = new Map<string, FocusedAgentOwner>()

    for (const row of sessions.filter(session => sessionMatchesStoredId(session, focused))) {
      const connectionId = String(row.connection_id || '').trim()
      const profile = normalizeProfileKey(row.profile)

      if (connectionId) {
        owners.set(`${connectionId}::${profile}`, { connectionId, profile })
      }
    }

    return owners.size === 1 ? [...owners.values()][0] : null
  }
)

/** The agent a draft's Send goes to: `resolveNewChatOwnerRoute`, which reads the draft route, the
 *  `pinNewChatProfile` pin and its source (the computed above subscribes to each of them). A pin that
 *  route cannot place on a connection (the legacy profile door) still names its agent. */
function draftOwner(
  pinned: null | string,
  activeProfile: string,
  connection: ReturnType<typeof $connection.get>
): FocusedAgentOwner {
  const activeConnectionId = windowConnectionId(connection)
  const route = resolveNewChatOwnerRoute()

  return route
    ? { connectionId: route.connectionId.trim() || activeConnectionId, profile: normalizeProfileKey(route.profile) }
    : { connectionId: activeConnectionId, profile: normalizeProfileKey(pinned || activeProfile) }
}

/** The focused agent's profile: the owner's, else the focused row's stamp, else the window's agent. */
export const $focusedAgentProfile = computed(
  [$focusedAgentOwner, $focusedStoredSessionId, $sessions, $activeGatewayProfile],
  (owner, focused, sessions, activeProfile) =>
    owner?.profile || rememberedSessionProfile(sessions, focused, activeProfile)
)

/** The agent a plugin's own backend calls (`ctx.rest`, `ctx.socket`) go to: always on the window's
 *  machine. The focused agent is kept when it lives there; an agent on another machine (a chat or
 *  draft from another source) falls back to the window's own agent. */
export const $pluginAgentOwner = computed(
  [$focusedAgentOwner, $activeGatewayProfile, $connection],
  (owner, activeProfile, connection): FocusedAgentOwner | null => {
    const connectionId = windowConnectionId(connection)

    if (!connectionId) {
      return owner
    }

    return owner && owner.connectionId === connectionId
      ? owner
      : { connectionId, profile: normalizeProfileKey(activeProfile) }
  }
)

/** The profile `host.state.profile` names: the same agent `ctx.rest` / `ctx.socket` reach. */
export const $pluginAgentProfile = computed(
  [$pluginAgentOwner, $focusedAgentProfile],
  (owner, focusedProfile) => owner?.profile || focusedProfile
)

// A plugin's `ctx.rest` / `ctx.socket` go to the same agent `host.state.profile` names.
setPluginRequestOwner($pluginAgentOwner)
