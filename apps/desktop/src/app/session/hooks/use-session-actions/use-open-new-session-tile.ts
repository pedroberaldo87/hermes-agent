import { useCallback } from 'react'

import { defaultNewSessionTarget } from '@/app/session/new-session-route'
import { findGroupOfPane } from '@/components/pane-shell/tree/model'
import { $layoutTree, focusedSessionTabAnchor } from '@/components/pane-shell/tree/store'
import { $workspaceMode } from '@/components/pane-shell/workspace-scope'
import { useI18n } from '@/i18n'
import { noteDraftTabFolder } from '@/store/fresh-draft-cwd'
import { requestGatewayForAgent, retainGatewayForAgent } from '@/store/gateway'
import { currentGatewaySwitchToken, isCurrentGatewaySwitch } from '@/store/gateway-switch'
import { notify, notifyError } from '@/store/notifications'
import {
  $activeGatewayProfile,
  $newChatProfile,
  $profiles,
  type AgentProfileRoute,
  normalizeProfileKey,
  resolveActiveSourceOwnerRoute,
  resolveNewChatOwnerRoute
} from '@/store/profile'
import { projectProfile, resolveNewSessionCwd } from '@/store/projects'
import {
  $connection,
  $selectedStoredSessionId,
  setCurrentCwdExplicit,
  setCurrentCwdTransient,
  setSessionOwnerHint,
  setWorkspaceCwdOwner
} from '@/store/session'
import { currentUserSessionOpen } from '@/store/session-open-intent'
import {
  $sessionTiles,
  focusOpenSession,
  holdSessionOwnerUntilForeground,
  openSessionTile,
  patchSessionTile,
  sessionOwnerOpenable,
  type SessionTileWorkspaceScope,
  type TileDock
} from '@/store/session-states'
import { broadcastSessionsChanged } from '@/store/session-sync'
import { $sessionListSpansProfiles } from '@/store/shell-policy'
import { isSecondaryWindow, isWatchWindow } from '@/store/windows'
import type { SessionCreateResponse } from '@/types/hermes'

import { markSessionCreatedThisRun } from './created-this-run'
import type { SessionActionsOptions } from './options'
import {
  buildNewSessionTileCreate,
  createNewSessionTile,
  discardPendingProjectCreate,
  settlePendingProjectAfterCreate
} from './pending-project-create'
import { backgroundRuntimeOptions, runtimeOwner, runtimeOwnerProfile } from './runtime-owner'
import { tileWorkspaceScope } from './tile-workspace-scope'
import { applyRuntimeInfo, upsertOptimisticSession, upsertUnlistedSessionOwner } from './utils'

interface OpenNewSessionTileOptions extends Pick<SessionActionsOptions, 'getRouteToken' | 'requestGateway' | 'updateSessionState'> {
  newTileRequestRef: { current: number }
  chatPaneRevisionRef: { current: number }
}

interface OpenTileTarget {
  anchor?: string
  before?: null | string
  cwd?: null | string
  /** Bind the create to the armed project New chat (`$pendingPortalProjectForNewChat`). */
  claimPendingProject?: boolean
  listed?: boolean
  profile?: string
  route?: AgentProfileRoute | null
  workspaceScope?: SessionTileWorkspaceScope
}

function resolveTileTarget(options: OpenTileTarget | undefined) {
  // A tile anchored at a project path belongs to the profile the project
  // tree is rendered under — the same owner the fresh-draft "+" pins
  // (#79005). The occupied-chat "+" and project-row drags reach this
  // path instead, where a stale $newChatProfile pin would otherwise win
  // and land the session in the wrong profile (#124265). All-profiles
  // view has no owner and keeps the ordinary fallback.
  const projectOwnerProfile =
    options?.profile === undefined && typeof options?.cwd === 'string'
      ? (projectProfile() ?? undefined)
      : undefined

  const optionProfile = options?.profile ?? projectOwnerProfile

  // Fresh tile → the caller's workspace when one was named (the sidebar
  // "+" on a project/worktree lane), explicit null means Home/detached,
  // else the resolved new-session cwd (project scope → configured default).
  // `options?.cwd || resolve…` is wrong for Home: null is falsy and used
  // to fall through into the last project folder while main chat was
  // occupied (openTab path for "New session in Home").
  const explicitTarget =
    optionProfile !== undefined || options?.cwd !== undefined || options?.workspaceScope?.ownerRoute !== undefined

  const defaultTarget = options?.route === undefined && !explicitTarget ? defaultNewSessionTarget() : null

  // The project tree is rendered by the ACTIVE source: its profile pairs
  // with that source, never with the source a stale new-chat pin captured
  // on another connection (right profile, wrong host).
  const capturedRoute =
    options?.route !== undefined
      ? options.route
      : (options?.workspaceScope?.ownerRoute ??
        (defaultTarget
          ? defaultTarget.route
          : projectOwnerProfile
            ? resolveActiveSourceOwnerRoute(projectOwnerProfile)
            : resolveNewChatOwnerRoute(optionProfile)))

  // A named local profile uses the legacy profile-only transport (no
  // connectionId). Tab-strip "+" omits `options.profile`; the draft or
  // active profile is still the owner. Unique non-default local roster
  // names stay authoritative; default/remote/duplicate stay unresolved.
  const requestedProfile = normalizeProfileKey(
    optionProfile || defaultTarget?.profile || $newChatProfile.get() || $activeGatewayProfile.get()
  )

  const legacyOwnerProfile = resolveLegacyOwnerProfile(options, capturedRoute, requestedProfile)
  const workspaceScope = tileWorkspaceScope(options?.workspaceScope, capturedRoute, legacyOwnerProfile)
  return { capturedRoute, defaultTarget, legacyOwnerProfile, requestedProfile, workspaceScope }
}

function resolveLegacyOwnerProfile(
  options: OpenTileTarget | undefined,
  capturedRoute: AgentProfileRoute | null | undefined,
  requestedProfile: ReturnType<typeof normalizeProfileKey>
) {
  return options?.route == null &&
    !capturedRoute &&
    requestedProfile !== null &&
    requestedProfile !== 'default' &&
    $connection.get()?.mode !== 'remote' &&
    $profiles.get().filter(profile => normalizeProfileKey(profile.name) === requestedProfile).length === 1
      ? requestedProfile
      : undefined
}

function resolveOwnerDefaults(
  options: OpenTileTarget | undefined,
  dir: TileDock,
  capturedRoute: AgentProfileRoute | null | undefined,
  workspaceScope: SessionTileWorkspaceScope,
  connectionId: string | undefined
) {
  const retainedOwner = Boolean(
    capturedRoute && (options?.route || options?.workspaceScope?.ownerRoute) &&
    dir === 'center' && workspaceScope.workspaceMode === 'sessions' &&
    $sessionListSpansProfiles.get() && !isSecondaryWindow() && !isWatchWindow()
  )
  const useOwnerDefaults = Boolean(retainedOwner && capturedRoute && (
    capturedRoute.connectionId !== connectionId ||
    normalizeProfileKey(capturedRoute.targetProfile ?? capturedRoute.profile) !==
      normalizeProfileKey($activeGatewayProfile.get())
  ))
  return { retainedOwner, useOwnerDefaults }
}

function resolveTileDock(options: OpenTileTarget | undefined, retainedOwner: boolean) {
  const anchor = options?.anchor ?? (retainedOwner ? (focusedSessionTabAnchor() ?? 'workspace') : undefined)
  const tree = $layoutTree.get()
  const group = retainedOwner && anchor && tree ? findGroupOfPane(tree, anchor) : null
  const before = options?.before !== undefined
    ? options.before
    : group && anchor ? (group.panes[group.panes.indexOf(anchor) + 1] ?? null) : undefined
  return { anchor, before }
}

function resolveTileCwd(
  options: OpenTileTarget | undefined,
  useOwnerDefaults: boolean,
  capturedRoute: AgentProfileRoute | null | undefined,
  requestedProfile: ReturnType<typeof normalizeProfileKey>
) {
  // The default folder belongs to the profile the session is created in.
  // A dialled route names it: the Bot Mode "+" aims at the bot's profile
  // while requestedProfile still holds the window's.
  if (options?.cwd === null) {
    return ''
  }
  if (typeof options?.cwd === 'string') {
    return options.cwd.trim()
  }
  return useOwnerDefaults ? '' : resolveNewSessionCwd(runtimeOwnerProfile(capturedRoute, requestedProfile))
}

type TileFocusSnapshot = {
  tileRequest: number
  userOpen: ReturnType<typeof currentUserSessionOpen>
  paneRevision: number
  mainSelection: ReturnType<typeof $selectedStoredSessionId.get>
  routeToken: ReturnType<OpenNewSessionTileOptions['getRouteToken']>
  connectionId: string | undefined
  switchToken: ReturnType<typeof currentGatewaySwitchToken>
}

function ownsTileFocus(
  snapshot: TileFocusSnapshot,
  refs: Pick<OpenNewSessionTileOptions, 'newTileRequestRef' | 'chatPaneRevisionRef' | 'getRouteToken'>,
  workspaceMode: SessionTileWorkspaceScope['workspaceMode']
) {
  return snapshot.tileRequest === refs.newTileRequestRef.current && snapshot.userOpen === currentUserSessionOpen() &&
    snapshot.paneRevision === refs.chatPaneRevisionRef.current && snapshot.mainSelection === $selectedStoredSessionId.get() &&
    snapshot.routeToken === refs.getRouteToken() && snapshot.connectionId === $connection.get()?.connectionId &&
    isCurrentGatewaySwitch(snapshot.switchToken) && $workspaceMode.get() === workspaceMode
}

async function createOwnedTile(
  target: Pick<ReturnType<typeof resolveTileTarget>, 'capturedRoute' | 'legacyOwnerProfile'>,
  retainedOwner: boolean,
  { params, pendingProject }: Awaited<ReturnType<typeof buildNewSessionTileCreate>>,
  requestGateway: OpenNewSessionTileOptions['requestGateway']
) {
  const { capturedRoute, legacyOwnerProfile } = target
  // Same lease chain as createBackendSessionForSend: owner socket held
  // across the create, then the foreground hold carries it until the
  // tile is mounted ($sessionTiles names the owner from then on). Same
  // 'foreground' spawn priority too: "New session" / tab-strip "+" is a
  // direct user click, not background hydration.
  const releaseCreateLease = capturedRoute
    ? await retainGatewayForAgent(capturedRoute.connectionId, capturedRoute.profile, {
        spawnPriority: 'foreground'
      })
    : () => undefined

  let created: SessionCreateResponse
  let stored: string | undefined

  try {
    created = await createNewSessionTile(capturedRoute, params, requestGateway, pendingProject)

    stored = created.stored_session_id
    // A create must return a fresh id. We cannot attach it to an open
    // pane keyed by this same bare id (including a different wire profile).
    if (stored && retainedOwner && capturedRoute && (
      $selectedStoredSessionId.get() === stored || $sessionTiles.get().some(tile => tile.storedSessionId === stored) ||
      !sessionOwnerOpenable(stored, capturedRoute)
    )) {
      discardPendingProjectCreate(pendingProject)
      return { status: 'conflict' as const }
    }

    if (stored && capturedRoute) {
      // Same ownership transition as createBackendSessionForSend: the
      // route that minted the session is its exact owner from this
      // moment on, and its socket stays pinned until the tile mounts.
      setSessionOwnerHint(stored, capturedRoute)
      holdSessionOwnerUntilForeground(stored, capturedRoute)
    } else if (stored && legacyOwnerProfile) {
      // The tile below persists this bare owner as the stored-id hint;
      // bridge the create-to-mount gap with the same profile pool.
      holdSessionOwnerUntilForeground(stored, legacyOwnerProfile)
    }
  } finally {
    releaseCreateLease()
  }

  if (!stored) {
    const closeCreated = capturedRoute
      ? requestGatewayForAgent(capturedRoute.connectionId, capturedRoute.profile, 'session.close', {
          session_id: created.session_id
        })
      : requestGateway('session.close', { session_id: created.session_id })

    await closeCreated.catch(() => undefined)
    return { status: 'missing' as const }
  }
  return { status: 'created' as const, created, stored }
}

function focusCreatedTile(
  stored: string, dir: TileDock, workspaceScope: SessionTileWorkspaceScope, retainedOwner: boolean,
  ownsFocus: boolean, cwdExplicit: boolean, cwd: string | undefined
) {
  if (ownsFocus && (!retainedOwner || $sessionTiles.get().some(tile => tile.storedSessionId === stored))) {
    if (retainedOwner) {
      setCurrentCwdExplicit(cwdExplicit)
    }
    if (dir === 'center' && cwd) {
      setCurrentCwdTransient(cwd)
      setWorkspaceCwdOwner(stored)
    }
    focusOpenSession(stored, workspaceScope)
  }
}

/** Create and dock a chat; an explicitly routed Portal tab never re-homes the window. */
export function useOpenNewSessionTile({
  getRouteToken,
  requestGateway,
  updateSessionState,
  newTileRequestRef,
  chatPaneRevisionRef
}: OpenNewSessionTileOptions) {
  const { t } = useI18n()
  const copy = t.desktop

  return useCallback(
    async (
      dir: TileDock = 'right',
      options?: OpenTileTarget
    ) => {
      const listed = options?.listed ?? true
      const tileRequest = ++newTileRequestRef.current
      const userOpen = currentUserSessionOpen()
      const paneRevision = chatPaneRevisionRef.current
      const mainSelection = $selectedStoredSessionId.get()
      const routeToken = getRouteToken()
      const connectionId = $connection.get()?.connectionId
      const switchToken = currentGatewaySwitchToken()

      try {
        const { capturedRoute, defaultTarget, legacyOwnerProfile, requestedProfile, workspaceScope } = resolveTileTarget(options)
        const { retainedOwner, useOwnerDefaults } = resolveOwnerDefaults(options, dir, capturedRoute, workspaceScope, connectionId)
        const { anchor, before } = resolveTileDock(options, retainedOwner)
        const cwd = resolveTileCwd(options, useOwnerDefaults, capturedRoute, requestedProfile)

        // #52589 provenance for the tile path: an explicitly-passed cwd is a
        // deliberate workspace pick; a resolved default is inherited.
        const cwdExplicit = typeof options?.cwd === 'string'
        if (!retainedOwner) {
          setCurrentCwdExplicit(cwdExplicit)
        }

        // Bot-workspace tabs target an agent profile without switching the
        // window's ambient composer. Do not leak that unrelated session's
        // composer selection (manual model/provider, reasoning effort, fast
        // flag) into the bot's chat; omitting them lets the selected profile
        // supply its configured defaults. Ordinary Sessions tiles keep the
        // sticky composer override.
        //
        // No `hidden` here, in either mode. Only Bot Mode's PLUMBING sessions
        // are born hidden, and each mints its own row: the canonical Bot Chat
        // (`hermes-bots/canonical-chat.ts`) and group member sessions
        // (`hermes-bots/group-turns.ts`). Every session this path creates is a
        // side chat the user asked for by hand — "New chat with this bot" and
        // the Bot Mode tab-strip "+" / ⌘T — so it is an ordinary conversation
        // in the bot's profile and stays listed, exactly as
        // `apps/desktop/src/AGENTS.md` and the hide sweep's title allow-list
        // (`hermes-bots/session-sweep.ts`) already promise. Blanket-hiding the
        // mode stranded them: unlisted in the Sessions sidebar, skipped by
        // `/resume`, and reachable only while their tab stayed open, since the
        // bot row opens the canonical chat and "Open recent session" reads
        // `last_session`, which never reports a hidden row.
        // A project's New chat still lands in that project when it opens as its own tab.
        const { params, pendingProject } = await buildNewSessionTileCreate(
          cwd, capturedRoute, requestedProfile, options, defaultTarget, workspaceScope.workspaceMode,
          { cwdExplicit, retainedOwner, useOwnerDefaults }
        )

        const result = await createOwnedTile({ capturedRoute, legacyOwnerProfile }, retainedOwner, { params, pendingProject }, requestGateway)
        if (result.status !== 'created') {
          notify(result.status === 'conflict'
            ? { kind: 'error', title: copy.sessionOwnerConflictTitle, message: copy.sessionOwnerConflictBody }
            : { kind: 'error', title: copy.sessionUnavailable, message: copy.createSessionFailed })
          return
        }
        const { created, stored } = result

        markSessionCreatedThisRun(stored)
        // An omitted cwd lets the owning backend report its own folder. Do
        // not cache it as explicit Home: the draft would mask that folder.
        if (!useOwnerDefaults || options?.cwd !== undefined) {
          noteDraftTabFolder(created.session_id, cwd)
        }

        // Seed the per-runtime cache so the tile renders immediately without a
        // redundant resume. Only add the row to the SIDEBAR when `listed` — an
        // unlisted (draft) tab stays out of the session list until its first
        // turn persists and a refresh surfaces it. An unlisted draft still
        // records an ownership stub (same stamps, off-list atom): without it a
        // draft minted on the legacy ambient route (null route) owns NOTHING
        // the ladder reads — no tile route, no hint, no row — and its
        // immediate session.resume fails closed on multi-profile installs
        // (#102792).
        // A thin reply can omit cwd. Stamp the requested folder (or no folder)
        // rather than importing the editor's current cwd after a source switch.
        const createdForList = retainedOwner && created.info?.cwd == null
          ? { ...created, info: { ...created.info, cwd } }
          : created
        if (listed) {
          upsertOptimisticSession(createdForList, stored, null, null, null, undefined, capturedRoute)
        } else {
          upsertUnlistedSessionOwner(createdForList, stored, capturedRoute)
        }

        settlePendingProjectAfterCreate(pendingProject, stored)

        // A tile lives in its OWN worktree, so it must not run the full
        // foreground composer publish. A CENTER tile is the focused surface,
        // though, and the Files pane still keys off the global `$currentCwd` —
        // so the right rail kept showing the previous session's tree when a
        // Project "+" created a session while the main chat was occupied
        // (#76696). Split/side tiles deliberately stay isolated.
        const tileOwner = runtimeOwner(capturedRoute, requestedProfile)
        const runtimeInfo = applyRuntimeInfo(created.info, backgroundRuntimeOptions(capturedRoute, requestedProfile))
        updateSessionState(
          created.session_id,
          state => ({ ...state, ...(runtimeInfo ?? {}), owner: tileOwner ?? state.owner }),
          stored
        )

        const ownsFocus = !retainedOwner || ownsTileFocus({
          tileRequest, userOpen, paneRevision, mainSelection, routeToken, connectionId, switchToken
        }, { newTileRequestRef, chatPaneRevisionRef, getRouteToken }, workspaceScope.workspaceMode)
        openSessionTile(stored, dir, anchor, before, workspaceScope)
        patchSessionTile(stored, { runtimeId: created.session_id })

        focusCreatedTile(stored, dir, workspaceScope, retainedOwner, ownsFocus, cwdExplicit, runtimeInfo?.cwd)

        if (listed) {
          broadcastSessionsChanged()
        }
      } catch (error) {
        notifyError(error, copy.createSessionFailed)
      }
    },
    [chatPaneRevisionRef, copy, getRouteToken, newTileRequestRef, requestGateway, updateSessionState]
  )
}
