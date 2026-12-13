import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { vi } from 'vitest'

import { $apiRequestScope } from '@/api/client'
import { StableNavigateProvider } from '@/app/stable-navigate'
import { $treeDragging } from '@/components/pane-shell/tree/store'
import { SidebarProvider } from '@/components/ui/sidebar'
import { RootTooltipProvider } from '@/components/ui/tooltip'
import { $pluginRecords } from '@/contrib/plugins-store'
import { $openBotChat, $pendingBotOpen } from '@/plugins/hermes-bots/bot-state'
import { $botMeta, $lastRoster } from '@/plugins/hermes-bots/data'
import { $groupChats } from '@/plugins/hermes-bots/group-chat'
import { openRosterBot } from '@/plugins/hermes-bots/roster-actions'
import { $hiddenSidebarAgents, $hiddenSidebarAgentsExpanded, $portalPinnedSectionOpen, $sidebarAgentExpanded, $sidebarAgentScroll } from '@/store/agent-sidebar-preferences'
import { $connectionsRegistry } from '@/store/connection-registry-state'
import { $fleetRoster } from '@/store/fleet-roster'
import { $pinnedSessionIds, $sessionsLimit, $sidebarPinsOpen, $sidebarRecentsOpen, $sidebarShowArchived, setPortalOrdering, SIDEBAR_SESSIONS_PAGE_SIZE } from '@/store/layout'
import { $portalNonExplicitShelfSessions } from '@/store/portal-projects'
import { $portalCarriedSessions, $portalDetachedSessionIds, $portalNoProjectPreviewSessions } from '@/store/portal-projects-carried'
import { resetDetachedPortalSessionHydration } from '@/store/portal-projects-sync'
import { $profiles } from '@/store/profile'
import { $worktreeDialog } from '@/store/projects'
import { $cronSessions, $gatewayState, $messagingPlatformTotals, $messagingSessions, $messagingTruncated, $selectedStoredSessionId, $sessionProfilesTruncated, $sessions, $sessionsLoadError, $sessionsLoading } from '@/store/session'
import { resetSessionPinMirror } from '@/store/session-pin-sync'
import { $sessionTiles } from '@/store/session-states'
import { $sessionWindows } from '@/store/session-windows'
import { setPortalPreferred } from '@/store/shell-variant'
import { $archivedSessions } from '@/store/sidebar-archive'
import { makeSessionInfo } from '@/test/session-info'

import { $portalPinOrder } from './portal/portal-pin-order'
import { PortalSidebar } from './portal/portal-sidebar'
import { $sessionListPinDragging } from './reorderable-list'
import { $simplifiedPinnedRows } from './use-simplified-pin-writes'

export function portalSidebarFixture() {
  const Sidebar = PortalSidebar
  const navigate = vi.fn()
  const resume = vi.fn()

  const noop = () => {}

  function Route() {
    return <output data-testid="route">{useLocation().search}</output>
  }

  function mount(overrides: Partial<ComponentProps<typeof PortalSidebar>> = {}) {
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><StableNavigateProvider>
          <RootTooltipProvider>
            <SidebarProvider>
              <Sidebar
                currentView="chat"
                onArchiveSession={noop}
                onBranchSession={noop}
                onDeleteSession={noop}
                onLoadMoreSessions={noop}
                onManageCronJob={noop}
                onNavigate={navigate}
                onNewSessionInWorkspace={noop}
                onNewSessionSplit={noop}
                onResumeSession={resume}
                onRetrySessions={noop}
                onTriggerCronJob={async () => {}}
                {...overrides}
              />
              <Route />
            </SidebarProvider>
          </RootTooltipProvider>
        </StableNavigateProvider></MemoryRouter>
      </QueryClientProvider>
    )
  }

  function setup() {
    setPortalOrdering('updated')
    $hiddenSidebarAgents.set([])
    $hiddenSidebarAgentsExpanded.set(false)
    $sidebarAgentExpanded.set({})
    $sidebarAgentScroll.set(0)
    setPortalPreferred(true)
    $apiRequestScope.set({ connectionId: null, profile: null })
    $gatewayState.set('idle')
    $selectedStoredSessionId.set(null)
    $sessionTiles.set([])
    $openBotChat.set(null)
    $pendingBotOpen.set(null)
    vi.mocked(openRosterBot).mockClear()
    $connectionsRegistry.set(null)
    $fleetRoster.set(null)
    $profiles.set([
      { name: 'default', is_default: true },
      { name: 'research', display_name: 'Research', is_default: false }
    ] as typeof $profiles.value)
    $sessions.set([
      makeSessionInfo({ id: 'pinned', title: 'Pinned plan', profile: 'research', pinned: true }),
      makeSessionInfo({ id: 'regular', title: 'Regular chat', profile: 'default' })
    ])
    $sessionsLoading.set(false)
    $sessionsLoadError.set(false)
    $messagingTruncated.set(false)
    $messagingPlatformTotals.set({})
    $sessionProfilesTruncated.set({})
    $messagingSessions.set([])
    $cronSessions.set([])
    $pinnedSessionIds.set([])
    $botMeta.set({})
    $groupChats.set({})
    $lastRoster.set([])
    $treeDragging.set(null)
    $sessionListPinDragging.set(false)
    $worktreeDialog.set(null)
    $portalCarriedSessions.set({})
    $portalDetachedSessionIds.set({})
    $portalNoProjectPreviewSessions.set({})
    $portalNonExplicitShelfSessions.set({})
    resetDetachedPortalSessionHydration()
    $sidebarPinsOpen.set(true)
    $sidebarRecentsOpen.set(true)
    $sidebarShowArchived.set(false)
    $archivedSessions.set([])
    $portalPinnedSectionOpen.set(true)
    $portalPinOrder.set([])
    navigate.mockClear()
    resume.mockClear()
  }

  async function teardown() {
    cleanup()
    // Radix restores focus on the next task; finish before JSDOM is torn down.
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 0)
    await promise
    $portalPinOrder.set([])
    $simplifiedPinnedRows.set(new Map())
    // A sidebar pin write records module-global pin-sync state (guards, the local pin set).
    resetSessionPinMirror()
    $pluginRecords.set({})
    $botMeta.set({})
    $groupChats.set({})
    $sessionsLimit.set(SIDEBAR_SESSIONS_PAGE_SIZE)
    $sessionWindows.set({})
    $lastRoster.set([])
    $treeDragging.set(null)
    $sessionListPinDragging.set(false)
    $worktreeDialog.set(null)
    vi.restoreAllMocks()
    setPortalPreferred(false)
    $sessions.set([])
    $archivedSessions.set([])
    $sidebarShowArchived.set(false)
    $sessionTiles.set([])
    $apiRequestScope.set({ connectionId: null, profile: null })
    $gatewayState.set('idle')
    $selectedStoredSessionId.set(null)
    $openBotChat.set(null)
    $pendingBotOpen.set(null)
    $fleetRoster.set(null)
  }

  return { mount, navigate, resume, setup, teardown }
}
