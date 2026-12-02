import { NO_PROJECT_ID } from '@/app/chat/sidebar/projects/workspace-groups'
import { $defaultProfileRoute, clearProfilePick, profilePickedInWindow } from '@/store/default-profile'
import { activeGatewayConnectionId } from '@/store/gateway'
import { notifyError } from '@/store/notifications'
import {
  $newChatProfile,
  $newChatRoute,
  type AgentProfileRoute,
  captureNewChatSource,
  ensureGatewayAgent,
  ensureGatewayProfile,
  invalidateNewChatIntent,
  pinLegacyNewChatProfile
} from '@/store/profile'
import { $projectScope, ALL_PROJECTS } from '@/store/project-scope'
import {
  isPeerInstanceWindow,
  isProfilePinnedWindow,
  windowConnectionOverride,
  windowProfileOverride
} from '@/store/windows'

type NewSessionTarget = { profile: string; route: AgentProfileRoute | null }

/** Hermes' root profile (`~/.hermes`): what "default" means with no saved
 *  Desktop preference. */
const ROOT_PROFILE = 'default'

function inProjectScope(): boolean {
  const project = $projectScope.get()

  return project !== ALL_PROJECTS && project !== NO_PROJECT_ID
}

/** Only generic New Session actions consult this preference. Explicit profile,
 * agent, project and existing-session actions keep their captured owner, and
 * once this window has picked an owner (switcher, an agent's New chat,
 * `/profile`) generic New Session follows that pick instead. */
export function defaultNewSessionTarget(): NewSessionTarget | null {
  if (inProjectScope()) {
    return null
  }

  // The window's own pick outranks both the saved default and a profile
  // window's launch profile: the user chose where this window works now.
  if (profilePickedInWindow()) {
    return null
  }

  // An ordinary New Window inherits its opener only for boot. Reusing that
  // seed here would undo a later device/profile selection. Only an explicit
  // "Open profile in new window" makes the peer's launch route a default.
  const profile = !isPeerInstanceWindow() || isProfilePinnedWindow() ? windowProfileOverride() : null
  const saved = profile ? { connectionId: windowConnectionOverride(), profile } : $defaultProfileRoute.get()

  if (!saved) {
    return null
  }

  // A captured target can explicitly choose the legacy profile door (null
  // route), distinct from no default and from the override-bypassing `local`.
  return {
    profile: saved.profile,
    route: saved.connectionId === null ? null : { connectionId: saved.connectionId, profile: saved.profile }
  }
}

/** The root profile on the source the user is looking at (legacy door when
 *  the primary has no registry identity). */
function rootProfileTarget(): NewSessionTarget {
  const connectionId = activeGatewayConnectionId()

  return { profile: ROOT_PROFILE, route: connectionId ? { connectionId, profile: ROOT_PROFILE } : null }
}

/** The generic "New session" doors (sidebar row, ⌘N): a plain session, never
 *  the owner an earlier action pinned. A bot chat pins its exact route
 *  (`pinNewChatRoute`) and selecting another bot does not unpin it, so a door
 *  that kept the pin opened the PREVIOUS bot's session. Drops the whole intent
 *  (profile, route, source), then targets the default-profile preference, else
 *  the root `default` profile: the ambient profile is whichever bot or
 *  workspace was selected last, which the user never chose as a default. A
 *  project scope keeps its own owner, and so does an owner this window picked
 *  itself (see `defaultNewSessionTarget`): that pick is the user's choice. */
export function prepareGenericNewSession(): void {
  if (profilePickedInWindow()) {
    return
  }

  $newChatProfile.set(null)
  $newChatRoute.set(null)
  captureNewChatSource()
  applyNewSessionTarget(defaultNewSessionTarget() ?? (inProjectScope() ? null : rootProfileTarget()))
}

/** The agent the generic doors (sidebar row, ⌘N) open in, for a control that names it before the
 *  click: the default-profile preference, else the root `default` profile on the active source.
 *  Null in a project scope (the project keeps its own owner) or without a source identity. */
export function genericNewSessionOwner(): { connectionId: null | string; profile: string } | null {
  const target = defaultNewSessionTarget() ?? (inProjectScope() ? null : rootProfileTarget())

  return target ? { connectionId: target.route?.connectionId ?? null, profile: target.profile } : null
}

export function prepareDefaultNewSession(): void {
  invalidateNewChatIntent()
  applyNewSessionTarget(defaultNewSessionTarget())
}

function applyNewSessionTarget(target: NewSessionTarget | null): void {
  if (target) {
    // The default wins this new session: a pick still dialing no longer counts.
    clearProfilePick()
    prepareNewSessionFor(target)
  }
}

/** Pin the next new chat to `target` exactly (a null route is the legacy
 *  profile-only door, never the active remote) and bring its backend forward;
 *  `onOpened` runs once that backend opened. */
export function prepareNewSessionFor(
  target: { profile: string; route: AgentProfileRoute | null },
  onOpened?: () => void
): void {
  if (target.route) {
    $newChatProfile.set(target.profile)
    $newChatRoute.set(target.route)
    captureNewChatSource(target.route.connectionId)
  } else {
    pinLegacyNewChatProfile(target.profile)
  }

  const activation = target.route
    ? ensureGatewayAgent(target.route.connectionId, target.profile)
    : ensureGatewayProfile(target.profile, { forceLegacyRoute: true })

  void activation.then(onOpened).catch(error => {
    notifyError(error, `Failed to open profile "${target.profile}"`)
  })
}
