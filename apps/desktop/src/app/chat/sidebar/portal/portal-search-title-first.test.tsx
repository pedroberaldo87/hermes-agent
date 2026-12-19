// Sidebar search: a chat whose own title holds the query must not sink below chats that only mention
// it in their messages, and worker runs (Kanban, one-shot, subagent, tool) must not use up the
// server's per-agent hits.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as apiClient from '@/api/client'
import { StableNavigateProvider } from '@/app/stable-navigate'
import { SidebarProvider } from '@/components/ui/sidebar'
import { RootTooltipProvider } from '@/components/ui/tooltip'
import { en } from '@/i18n/en'
import { $sidebarShowArchived } from '@/store/layout'
import { $profiles } from '@/store/profile'
import { $sessions, $sessionsLoading } from '@/store/session'
import { setPortalPreferred } from '@/store/shell-variant'
import { $archivedSessions } from '@/store/sidebar-archive'
import { makeSessionInfo } from '@/test/session-info'

import { PortalSidebar } from './portal-sidebar'

vi.mock('@/plugins/hermes-bots/i18n', async original =>
  (await import('@/test/bots-screen-mocks')).botsI18nMock(original)
)

const noop = () => {}

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <StableNavigateProvider>
          <RootTooltipProvider>
            <SidebarProvider>
              <PortalSidebar
                currentView="chat"
                onArchiveSession={noop}
                onBranchSession={noop}
                onDeleteSession={noop}
                onLoadMoreSessions={noop}
                onManageCronJob={noop}
                onNavigate={noop}
                onNewSessionInWorkspace={noop}
                onNewSessionSplit={noop}
                onResumeSession={noop}
                onRetrySessions={noop}
                onTriggerCronJob={async () => {}}
              />
            </SidebarProvider>
          </RootTooltipProvider>
        </StableNavigateProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function searchFor(value: string) {
  fireEvent.click(screen.getByRole('button', { name: en.sidebar.searchAria }))
  fireEvent.change(screen.getByRole('textbox', { name: en.sidebar.searchAria }), { target: { value } })
}

/** Every chat row the sidebar lists, top to bottom, as their titles. */
const listedTitles = (container: HTMLElement) =>
  [...container.querySelectorAll('.portal-session-row [data-slot="session-title"]')].map(el => el.textContent)

const profile = (name: string) => ({ name, is_default: name === 'default' })

beforeEach(() => {
  setPortalPreferred(true)
  $profiles.set([profile('default')] as typeof $profiles.value)
  $sessionsLoading.set(false)
  $archivedSessions.set([])
  $sidebarShowArchived.set(false)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  setPortalPreferred(false)
  $sessions.set([])
  $archivedSessions.set([])
})

describe('sidebar search puts title matches first', () => {
  it('lists a chat titled with the query above a more recent chat that only mentions it', () => {
    // The mention is the most recent match, so recency alone would list it first.
    $sessions.set([
      makeSessionInfo({ id: 'mention', last_active: 900, preview: 'the budget numbers', title: 'Weekly notes' }),
      makeSessionInfo({ id: 'titled', last_active: 100, title: 'Budget plan' })
    ])
    const { container } = mount()

    searchFor('budget')

    expect(listedTitles(container)).toEqual(['Budget plan', 'Weekly notes'])
  })

  it('moves the agent holding the title match above an agent with mentions only', () => {
    $profiles.set([profile('default'), profile('research')] as typeof $profiles.value)
    $sessions.set([
      makeSessionInfo({ id: 'mention', last_active: 900, preview: 'the budget numbers', profile: 'default', title: 'Weekly notes' }),
      makeSessionInfo({ id: 'titled', last_active: 100, profile: 'research', title: 'Budget review' })
    ])
    const { container } = mount()

    searchFor('budget')

    expect(listedTitles(container)).toEqual(['Budget review', 'Weekly notes'])
  })

  it('asks the server without worker runs and ranks its title hit above loaded mentions', async () => {
    $sessions.set([
      makeSessionInfo({ id: 'mention', last_active: 900, preview: 'the budget numbers', title: 'Weekly notes' })
    ])
    const real = apiClient.hermesApi
    const search = vi.spyOn(apiClient, 'hermesApi').mockImplementation(async request =>
      String(request.path).startsWith('/api/sessions/search?')
        ? {
            results: [
              { session_id: 'memo', title: 'Old budget memo', session_started: 40, last_active: 50, snippet: 'budget', profile: 'default' }
            ]
          }
        : real(request)
    )
    const { container } = mount()

    searchFor('budget')

    await screen.findByText('Old budget memo')
    const paths = search.mock.calls.map(([request]) => String(request.path)).filter(path => path.startsWith('/api/sessions/search?'))
    expect(paths.length).toBeGreaterThan(0)

    for (const path of paths) {
      const excluded = new URLSearchParams(path.split('?')[1]).get('exclude_sources')?.split(',') ?? []
      expect(excluded).toEqual(expect.arrayContaining(['kanban', 'oneshot', 'subagent', 'tool']))
    }

    await waitFor(() => expect(listedTitles(container)).toEqual(['Old budget memo', 'Weekly notes']))
  })
})
