import { useCallback, useEffect } from 'react'

import type { useSessionActions } from '@/app/session/hooks/use-session-actions'
import { prepareGenericNewSession } from '@/app/session/new-session-route'
import type { SidebarNavItem } from '@/app/types'
import { $newSessionTabAction } from '@/components/pane-shell/tree/store'
import { setWorkspaceScope } from '@/components/pane-shell/workspace-scope'
import { $hermesStarting } from '@/store/boot'

import { type NewSessionTabOwner, startNewSessionBesideFocusedTab } from './focused-tab-open'
import { $newSessionBesideAction } from './new-session-beside'
import { openNewSessionTab as openNewSessionTabAction } from './new-session-tab'

type SessionActions = ReturnType<typeof useSessionActions>

/**
 * The window's "new session" doors, in one place:
 * - `openNewSessionTab`: the tab-strip "+" and ⌘T always stack a new tab (see `openNewSessionTab`).
 *   Registered here as the strip's "+" action (the generic renderer stays session-agnostic; null
 *   until wired hides the glyph).
 * - `startNewSession` / `navigateSidebar`: the sidebar "New session" row and ⌘N open a new tab
 *   beside the focused session tab, main included, never over it; main is reset in place only
 *   when it is focused and already a blank new session (see `startNewSessionBesideFocusedTab`).
 *   Both open a GENERIC session: they drop any owner an earlier bot chat pinned and target the
 *   default-profile preference, else the root `default` profile (`prepareGenericNewSession`);
 *   only "+"/⌘T aim at the selected bot.
 *   Every other sidebar row navigates as before.
 * - `$newSessionBesideAction`: the same beside-the-focused-tab rule for doors outside this hook
 *   that name their own owner (the redesigned sidebar's agent picker and per-agent "+").
 */
export function useNewSessionDoors(
  openNewSessionTile: SessionActions['openNewSessionTile'],
  startFreshSessionDraft: () => void,
  selectSidebarItem: (item: SidebarNavItem) => void
) {
  const openNewSessionTab = useCallback(() => openNewSessionTabAction(openNewSessionTile), [openNewSessionTile])

  useEffect(() => {
    $newSessionTabAction.set(openNewSessionTab)

    return () => $newSessionTabAction.set(null)
  }, [openNewSessionTab])

  // While Hermes is still starting nothing can create a tab: every door takes main.
  const openBeside = useCallback(
    (owner?: NewSessionTabOwner) => !$hermesStarting.get() && startNewSessionBesideFocusedTab(openNewSessionTile, owner),
    [openNewSessionTile]
  )

  useEffect(() => {
    $newSessionBesideAction.set(openBeside)

    return () => $newSessionBesideAction.set(null)
  }, [openBeside])

  const startNewSession = useCallback(() => {
    prepareGenericNewSession()

    if (!openBeside()) {
      startFreshSessionDraft()
    }
  }, [openBeside, startFreshSessionDraft])

  const navigateSidebar = useCallback(
    (item: SidebarNavItem) => {
      if (item.action === 'new-session') {
        prepareGenericNewSession()
      }

      if (item.action === 'new-session' && openBeside()) {
        setWorkspaceScope('sessions')

        return
      }

      selectSidebarItem(item)
    },
    [openBeside, selectSidebarItem]
  )

  return { navigateSidebar, openNewSessionTab, startNewSession }
}
