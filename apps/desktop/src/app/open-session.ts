/**
 * One door for "open this session" — every surface (sidebar, ⌘K, notifications,
 * session switcher, refs, cron/artifacts) goes through here so a chat that's
 * already a tile (or the main tab) is JUMPED TO instead of yanked into main.
 *
 * Intents:
 *   - `in-place` — focus existing tile/main, or route into main for a generic
 *     open. An exact owner or a Bot tab may supply a focused-tab destination.
 *   - `focused-tab` — open in the focused tab, or beside it on another machine.
 *   - `sidebar` — like `in-place`, but target the last focused Portal chat split.
 *   - `stack` (⌘K, notifications — anything that opens a chat from outside the
 *     workspace) — like `tab`, but may spend main or an open blank draft tab
 *     when either is empty.
 *   - `tab` (⌘/⌃-click / ⌘-Enter / session refs) — focus if already on screen,
 *     else open as a stacked session tab (never steals main from under you).
 *   - `window` (⇧⌘-click) — pop into its own window; falls back to `tab` when
 *     the bridge has no session-window support.
 */
import type { WorkspaceMode } from '@/contrib/types'
import { translateNow } from '@/i18n'
import { clearStaleBrowserProfileSearch, sessionRouteOwnerForWindow } from '@/lib/browser-session-url'
import { $connectionsRegistry, hasRegistryTopology } from '@/store/connection-registry-state'
import { notify } from '@/store/notifications'
import {
  $activeSessionId,
  $selectedStoredSessionId,
  $sessions,
  getSessionOwnerHints,
  lineageAliases,
  markSessionRead,
  ownerLookupSessionRows,
  portalOpenEvidence,
  requestSessionResume,
  sessionMatchesStoredId,
  sessionTitleRowConnection
} from '@/store/session'
import { $focusedStoredSessionId } from '@/store/session-focus'
import { noteUserSessionOpen } from '@/store/session-open-intent'
import { canOpenSessionOwner, confirmPortalRecovery } from '@/store/session-owner-open'
import { sessionOwnerMatchesRoute, sessionOwnerRouteFromRow, type SessionProfileRoute } from '@/store/session-request-router'
import {
  $sessionTiles,
  focusedSessionNeedsRoute,
  focusedSessionWorkspaceScope,
  focusOpenSession,
  frontMainIfSelected,
  openSessionTile,
  reuseBlankDraftTile,
  runtimeSessionOwner,
  sessionOwnerOpenable,
  setSessionTileWorkspaceScope
} from '@/store/session-states'
import { focusSidebarSession, sidebarAllowsFocusedTabFallback } from '@/store/session-states/chat-splits'
import { $sessionListSpansProfiles } from '@/store/shell-policy'
import { canOpenSessionWindow, isMainWindow, openSessionInNewWindow } from '@/store/windows'

import { openInFocusedSessionTab, preservesOtherMachineTab } from './chat/focused-tab-open'
import { $workspaceIsPage, routeSessionId, sessionRoute } from './routes'
import { noteSessionVisit } from './shell/session-history'

export type OpenSessionIntent = 'in-place' | 'main' | 'stack' | 'tab' | 'window'

type SessionPlacement = OpenSessionIntent | 'focused-tab' | 'sidebar'
export type OpenSessionNavigate = (to: string, options?: { replace?: boolean; state?: unknown }) => void

export interface OpenSessionWorkspaceScope {
  ownerRoute?: SessionProfileRoute
  workspaceMode: WorkspaceMode
  workspaceOwnerKey?: string
  workspaceTabTitle?: string
}

interface OpenSessionOptions {
  /** The primary's untagged legacy list predates persisted composite hints. */
  legacyUntaggedRow?: boolean
  /** Non-sidebar actions keep same-machine opens in main. */
  preferMain?: boolean
  /** Runs after owner/alias admission and placement, only for the main pane. */
  onMainOpen?: (id: string, owner?: SessionProfileRoute) => void
}

/**
 * Is the main tab holding a conversation worth preserving?
 *
 * A loaded chat may still be mid-turn, so replacing it with something else
 * throws away work the user can see. A blank draft has nothing to lose, which
 * is what lets the sidebar "+" and a `stack` open take the cheaper main path
 * instead of stacking a tab nobody asked for.
 */
export function mainChatOccupied(activeSessionId: null | string, selectedStoredSessionId: null | string): boolean {
  return Boolean(activeSessionId || selectedStoredSessionId)
}

/** Read modifiers the way session rows do — meta OR ctrl for tab, +shift for
 *  window. `base` is what an unmodified select means for the caller: the
 *  sidebar spends main (`in-place`), a palette-style open doesn't (`stack`). */
export function openSessionIntentFromModifiers(
  event?: null | { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean },
  base: OpenSessionIntent = 'in-place'
): OpenSessionIntent {
  if (!event) {
    return base
  }

  const mod = Boolean(event.metaKey || event.ctrlKey)

  if (mod && event.shiftKey) {
    return 'window'
  }

  if (mod) {
    return 'tab'
  }

  return base
}

/** Every door that opens a saved chat from a picker-like surface (the /resume
 * overlay, ⌘K session search, an artifact's "open chat") preserves the
 * workspace of the tab the user acted from. `intent` is the caller's unmodified
 * meaning (`in-place` for the overlay and artifacts, `stack` for ⌘K, or the
 * ⌘/⇧⌘ modifier result); a Bot-scoped `in-place` becomes `stack` so the chat
 * lands in the Bot tab instead of the Sessions main. */
export function openSessionFromPicker(
  storedSessionId: string,
  navigate: OpenSessionNavigate,
  intent: OpenSessionIntent = 'in-place'
): void {
  const workspaceScope = focusedSessionWorkspaceScope()
  const resolved = intent === 'in-place' ? (workspaceScope.workspaceMode === 'bots' ? 'stack' : 'focused-tab') : intent

  // Even reselecting main is explicit (#62045). Focusing a tile or popping
  // out must not leave a request for the main route to consume later.
  openSession(storedSessionId, navigate, resolved, workspaceScope, { onMainOpen: requestSessionResume })
}

/**
 * @param navigate Required for `in-place` (route into main when not on screen).
 *   `tab` / `window` route nothing themselves, and their state-only visit entry
 *   is recorded through the window's live router navigator
 *   (`useSessionHistoryReplay`), so a caller outside the router may pass a no-op.
 */
function navigateToMainSession(
  storedSessionId: string,
  navigate: OpenSessionNavigate,
  ownerRoute: SessionProfileRoute | undefined,
  needsRoute: boolean,
  syncUrl: boolean,
  onMainOpen?: OpenSessionOptions['onMainOpen']
): void {
  if (onMainOpen) {
    // Compression can rotate the selected segment while the URL stays on its root.
    const routedId = !needsRoute && typeof window !== 'undefined'
      ? routeSessionId(window.location.hash.replace(/^#/, '')) : null
    const rows = ownerLookupSessionRows()
    const ownRows = ownerRoute ? rows.filter(row => sessionOwnerMatchesRoute(sessionOwnerRouteFromRow(row), ownerRoute)) : rows
    const sameRoute = routedId && lineageAliases(storedSessionId, ownRows).includes(routedId)
    onMainOpen(sameRoute ? routedId : storedSessionId, ownerRoute)
  }
  if (needsRoute) {
    navigate(sessionRoute(storedSessionId, sessionRouteOwnerForWindow(ownerRoute)))
  }

  if (syncUrl) {
    clearStaleBrowserProfileSearch(ownerRoute)
  }
}

/** Promote a closed tile into main while carrying its owning route into the URL
 *  and clearing any stale top-level `?profile=` query parameter. */
export function promoteSessionToMain(
  storedSessionId: string,
  navigate: OpenSessionNavigate,
  ownerRoute?: SessionProfileRoute
): void {
  navigateToMainSession(storedSessionId, navigate, ownerRoute, true, true)
}

let openAttempt = 0

export function openSession(
  storedSessionId: string,
  navigate: OpenSessionNavigate,
  intent: SessionPlacement = 'focused-tab',
  workspaceScope: OpenSessionWorkspaceScope = { workspaceMode: 'sessions' },
  options: OpenSessionOptions = {}
): void | Promise<void> {
  if (!storedSessionId) {
    return
  }

  const attempt = ++openAttempt
  const popOut = intent === 'window' && canOpenSessionWindow()

  // A separate window has its own caches: the redesign's cross-profile list must
  // not touch a same-ID local row or tile while opening its other-owner twin
  // there. Classic marks the row read here first, as main does.
  if (popOut && $sessionListSpansProfiles.get()) {
    void openSessionInNewWindow(storedSessionId, { ownerRoute: workspaceScope.ownerRoute })

    return
  }

  const validated = admitSessionOpen(storedSessionId, workspaceScope, intent, options)
  if (!validated) {
    return
  }
  const owner = workspaceScope.ownerRoute
  if (owner && !sessionOwnerOpenable(storedSessionId, owner)) {
    // All regular opens stay synchronous. Only a previously quarantined, exact
    // row can pass admission in preview mode without being openable yet.
    const scope = { ...workspaceScope, ownerRoute: { ...owner } }
    return confirmPortalRecovery(storedSessionId, scope.ownerRoute,
      () => attempt === openAttempt && !!admitSessionOpen(storedSessionId, scope, intent, options),
      () => finishSessionOpen(storedSessionId, navigate, intent, scope, options, false, storedSessionId))
  }
  finishSessionOpen(storedSessionId, navigate, intent, validated.scope, options, popOut, validated.focusId)
}

function finishSessionOpen(
  storedSessionId: string, navigate: OpenSessionNavigate, intent: SessionPlacement,
  workspaceScope: OpenSessionWorkspaceScope, options: OpenSessionOptions, popOut: boolean, focusId: string
): void {

  // Any explicit open/focus means the user has seen the finished-turn marker.
  // Must run BEFORE the focus short-circuits below: clicking a session that is
  // already on screen (open tile, or the main session) would otherwise return
  // at focusOpenSession and never clear its unread dot.
  markSessionRead(storedSessionId)
  setSessionTileWorkspaceScope(focusId, workspaceScope)

  if (popOut) {
    void openSessionInNewWindow(storedSessionId, { ownerRoute: workspaceScope.ownerRoute })

    return
  }

  const botWorkspaceScope = workspaceScope.workspaceMode === 'bots' ? workspaceScope : undefined

  // No pop-out support → treat like a new tab.
  let resolved = intent === 'window' ? 'tab' : intent

  // A chat opened in this window: the launch restore must not close it.
  noteUserSessionOpen()

  // A tab focus does not change the route, so it leaves no entry of its own.
  // Capture the chat the window was working in: only an open that moves that
  // focus is a visit worth recording (`noteSessionVisit` skips a re-select).
  const focusBefore = $focusedStoredSessionId.get()

  if (resolved === 'main') {
    // Canonical relationship chats explicitly own the main workspace. Route
    // even when the session is already open as a tile; resumeSession removes
    // that redundant tile when the main surface binds.
    navigateToMainSession(storedSessionId, navigate, workspaceScope.ownerRoute, true, true, options.onMainOpen)

    return
  }

  // A `stack` open arrives from outside the workspace, so unlike a sidebar
  // click it can't assume main is spendable: it behaves like `tab`, except main
  // IS fair game while it's only a blank draft, and an already-open blank draft
  // tab is spent before a new one is stacked.
  let spendBlankDraft = false

  if (resolved === 'stack') {
    // A Bot-scoped picker is already inside a session tab, so its blank draft
    // is the surface the user expects `/resume` to replace. Main may be empty
    // or hidden behind the Bots workspace; treating that as an in-place open
    // routes the saved chat elsewhere while leaving the visible blank tab
    // active. Force the tab path so it first focuses an existing target, then
    // spends the scoped blank draft before stacking a new tab.
    spendBlankDraft =
      Boolean(botWorkspaceScope) || mainChatOccupied($activeSessionId.get(), $selectedStoredSessionId.get())
    resolved = spendBlankDraft ? 'tab' : 'in-place'
  }

  if (resolved === 'tab') {
    // Already on screen? Front it. openSessionTile would no-op on main without
    // focusing, or try to relocate an existing tile — neither is right for a
    // soft "open beside" link.
    const focused = focusOpenSession(focusId, workspaceScope)

    if (focused) {
      noteSessionVisit(navigate, focusId, workspaceScope, { before: focusBefore, focused })

      navigateToMainSession(
        focusId,
        navigate,
        workspaceScope.ownerRoute,
        focusedSessionNeedsRoute(focused, $workspaceIsPage.get()),
        focused === 'main',
        focused === 'main' ? options.onMainOpen : undefined
      )

      return
    }

    // Nothing to jump to, but an open tab may still be an empty "New session" —
    // that's the tab the user would have typed into, so spend it rather than
    // stacking a second blank one beside it.
    if (spendBlankDraft && reuseBlankDraftTile(focusId, workspaceScope)) {
      noteSessionVisit(navigate, focusId, workspaceScope, { before: focusBefore, focused: 'tile' })

      return
    }

    openSessionTile(focusId, 'center', undefined, undefined, workspaceScope)

    focusOpenSession(focusId, workspaceScope)
    noteSessionVisit(navigate, focusId, workspaceScope, { before: focusBefore, focused: 'tile' })

    return
  }

  openInPlace(focusId, navigate, workspaceScope, {
    intent,
    focusBefore,
    onMainOpen: options.onMainOpen,
    preferMain: options.preferMain
  })
}

/** Bare ids key main, tiles and read markers. Validate before changing any
 * of them, including while Portal is still discovering registered owners. */
function admitSessionOpen(
  id: string,
  scope: OpenSessionWorkspaceScope,
  intent: SessionPlacement,
  options: OpenSessionOptions
): { focusId: string; scope: OpenSessionWorkspaceScope } | null {
  const explicitRow = scope.workspaceMode === 'sessions' && scope.ownerRoute && (intent === 'in-place' || intent === 'focused-tab' || intent === 'sidebar' || intent === 'tab')
  if (!canOpenSessionOwner(id, scope.ownerRoute, explicitRow ? 'preview' : undefined)) {
    return null
  }
  if (!$sessionListSpansProfiles.get() || !isMainWindow() || scope.workspaceMode !== 'sessions') {
    return { focusId: id, scope }
  }

  // Search can expose a foreign twin or a quarantined root outside Recents.
  // Never let those temporary rows choose an owner for an unrouted open.
  const rows = explicitRow ? portalOpenEvidence().rows : ownerLookupSessionRows()
  const aliases = lineageAliases(id, rows)
  const matching = rows.filter(row => aliases.some(alias => sessionMatchesStoredId(row, alias)))
  const selected = $selectedStoredSessionId.get()
  const mainOwner = selected && aliases.includes(selected) ? runtimeSessionOwner($activeSessionId.get()) : undefined
  const { owner, conflict } = resolveOpenOwner(matching, aliases, scope.ownerRoute, mainOwner, options.legacyUntaggedRow)
  if (conflict) {
    notify({
      kind: 'error',
      title: translateNow('desktop.sessionOwnerConflictTitle'),
      message: translateNow('desktop.sessionOwnerConflictBody')
    })
    return null
  }
  if (!owner) {
    return { focusId: id, scope }
  }
  // Read-only preflight. Never recover via an alias or an inferred owner.
  if (aliases.some(alias => !canOpenSessionOwner(alias, owner,
    explicitRow && aliases.length === 1 && alias === id ? 'preview' : undefined))) {
    return null
  }

  // A pin or agent row can live outside Recents. Front the already-open
  // pane under the admitted owner's actual key, not a foreign alias.
  const own = lineageAliases(id, rows.filter(row => sessionOwnerMatchesRoute(sessionOwnerRouteFromRow(row), owner)))
  const focusId = portalOpenAlias(id, intent, own, selected)
  return { focusId, scope: scope.ownerRoute ? scope : { ...scope, ownerRoute: owner } }
}

function portalOpenAlias(id: string, intent: SessionPlacement, aliases: string[], selected: string | null): string {
  if ((intent !== 'in-place' && intent !== 'focused-tab' && intent !== 'sidebar') || aliases.length <= 1) {
    return id
  }
  return $sessionTiles.get().find(tile => aliases.includes(tile.storedSessionId))?.storedSessionId ??
    (selected && aliases.includes(selected) ? selected : id)
}

function resolveOpenOwner(
  rows: ReturnType<typeof ownerLookupSessionRows>,
  aliases: string[],
  explicitOwner: SessionProfileRoute | undefined,
  mainOwner: ReturnType<typeof runtimeSessionOwner>,
  legacyUntaggedRow?: boolean
) {
  const registered = $connectionsRegistry.get()
  const hints = aliases.flatMap(getSessionOwnerHints)
  // A legacy list row outranks a lone persisted hint, not a live binding or another exact row.
  const trustLegacyRow = legacyUntaggedRow && !hasRegistryTopology() && hints.length === 1
  const owners = [
    ...rows.map(row => sessionOwnerRouteFromRow(row) ?? (registered
      ? sessionOwnerRouteFromRow({ connection_id: sessionTitleRowConnection(row), profile: row.profile })
      : undefined)),
    ...(trustLegacyRow ? [] : hints),
    ...$sessionTiles.get().filter(tile => aliases.includes(tile.storedSessionId)).map(tile => tile.ownerRoute),
    typeof mainOwner === 'object' ? mainOwner : undefined
  ]
  const owner = explicitOwner ?? owners.find(candidate => candidate != null)
  const bareProfiles = new Set(rows.filter(row => !row.connection_id?.trim())
    .map(row => row.profile?.trim()).filter(Boolean))
  const conflict = owner
    ? owners.some(candidate => candidate && !sessionOwnerMatchesRoute(candidate, owner)) ||
      [...bareProfiles].some(profile => profile !== (owner.targetProfile ?? owner.profile))
    : bareProfiles.size > 1
  return { conflict, owner }
}

interface InPlaceOptions {
  intent: SessionPlacement
  focusBefore: null | string
  onMainOpen?: OpenSessionOptions['onMainOpen']
  preferMain?: boolean
}

/**
 * Already on screen (open tile, or the main session)? Jump to its tab;
 * otherwise open it in or beside the focused chat, or route into main.
 * From a full page (artifacts, skills, …) a `'main'` hit
 * still has to route back: fronting the workspace tab alone leaves the page
 * showing.
 */
function openInPlace(
  storedSessionId: string,
  navigate: OpenSessionNavigate,
  workspaceScope: OpenSessionWorkspaceScope,
  { intent, focusBefore, onMainOpen, preferMain }: InPlaceOptions
): void {
  const focused = intent === 'sidebar'
    ? focusSidebarSession(storedSessionId, workspaceScope, tile => preservesOtherMachineTab(tile, storedSessionId, workspaceScope))
    : focusOpenSession(storedSessionId, workspaceScope)

  // A Bot scope never claims a main hit, so don't replace a tile with the
  // chat main already holds. The fallback below fronts that chat.
  const mainHolds = lineageAliases(storedSessionId, $sessions.get()).includes($selectedStoredSessionId.get() ?? '')

  const openInTab = () => {
    // A stack open only reaches here when main is blank and the scope isn't Bots.
    // On a focus miss, use that empty pane instead of replacing a session tab.
    if (intent === 'stack') {
      return false
    }
    if (preferMain || (intent === 'sidebar' && !sidebarAllowsFocusedTabFallback())) {
      // Sidebar pointer focus must not replace an unrelated tab; a different
      // machine can still open beside it without disturbing either chat.
      return openInFocusedSessionTab(storedSessionId, workspaceScope, true, true)
    }
    if (intent === 'in-place' && !workspaceScope.ownerRoute && workspaceScope.workspaceMode !== 'bots') {
      return false
    }
    return openInFocusedSessionTab(storedSessionId, workspaceScope)
  }

  if (!focused && !mainHolds && openInTab()) {
    noteSessionVisit(navigate, storedSessionId, workspaceScope, { before: focusBefore, focused: 'tile' })

    return
  }

  noteSessionVisit(navigate, storedSessionId, workspaceScope, { before: focusBefore, focused })

  navigateToMainSession(
    storedSessionId,
    navigate,
    workspaceScope.ownerRoute,
    focusedSessionNeedsRoute(focused, $workspaceIsPage.get()),
    !focused || focused === 'main',
    focused === 'tile' ? undefined : onMainOpen
  )

  // The target may also be the chat MAIN already holds — a Bot Mode roster
  // click whose owner lost its tile (closing main promoted a neighbour tile
  // into the workspace pane). focusOpenSession declined the 'main' hit for the
  // Bot scope because a Bot tab for the same stored id must stay mintable, and
  // the navigate above changed nothing (the route already points there), so
  // front the pane here — or a zone parked on another bot's tile leaves the
  // click looking dead (#125899).
  if (!focused) {
    frontMainIfSelected(storedSessionId)
  }
}
