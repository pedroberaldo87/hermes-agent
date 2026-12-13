// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $apiRequestScope } from '@/api/client'
import { RootTooltipProvider } from '@/components/ui/tooltip'
import { en } from '@/i18n/en'
import { $hiddenSidebarAgents, agentSidebarKey } from '@/store/agent-sidebar-preferences'
import { $fleetRoster } from '@/store/fleet-roster'
import {
  $pinnedSessionIds,
  $portalOrdering,
  $sidebarOrdering,
  $sidebarShowArchived,
  $sidebarStatusFilter,
  setPortalOrdering,
  setSidebarOrdering,
  setSidebarShowArchived
} from '@/store/layout'
import { $portalNonExplicitShelfSessions } from '@/store/portal-projects'
import type * as ProfileModule from '@/store/profile'
import { $sessions } from '@/store/session'
import type { SessionDotState } from '@/store/session-dot-state'
import { $sessionTiles } from '@/store/session-states'
import { resetSidebarMessagingStateForTests } from '@/store/sidebar-messaging'
import { stubMenuDomApis } from '@/test/jsdom'
import { makeSessionInfo } from '@/test/session-info'

import { portalSidebarFixture } from '../portal-sidebar-fixture'

import { PortalActiveFilterBar, PortalFilterMenu, resetPortalSidebarFilters } from './portal-filter-menu'
import { filterPortalSessions, sortPortalSessionsForView } from './portal-session-filter'

vi.mock('@/plugins/hermes-bots/roster-actions', () => ({ openRosterBot: vi.fn(async () => true) }))
vi.mock('@/plugins/hermes-bots/create-dialog', () => ({ CreateGroupChatDialog: () => <div role="dialog" /> }))
// Bot Mode's copy hook reads the plugin runtime, which this harness never boots: bind it to the
// bundles directly, as the other Bot Mode component tests do (botsText()).
vi.mock('@/plugins/hermes-bots/i18n', async original => (await import('@/test/bots-screen-mocks')).botsI18nMock(original))

vi.mock('@/store/profile', async importOriginal => ({
  ...(await importOriginal<typeof ProfileModule>()),
  ensureGatewayProfile: vi.fn(async () => {}),
  newSessionInProfile: vi.fn()
}))
beforeEach(() => {
  stubMenuDomApis()
  $sessions.set([])
  resetSidebarMessagingStateForTests()
  resetPortalSidebarFilters()
})

afterEach(() => {
  cleanup()
  resetSidebarMessagingStateForTests()
  resetPortalSidebarFilters()
})

function openMenu() {
  fireEvent.pointerDown(screen.getByRole('button', { name: en.sidebar.filter.filters }), {
    button: 0,
    ctrlKey: false
  })
}

describe('portal-session-filter (HADESK-247)', () => {
  const s1 = makeSessionInfo({
    actual_cost_usd: 0.05,
    id: 's1',
    input_tokens: 100,
    last_active: 300,
    output_tokens: 50,
    started_at: 100
  })
  const s2 = makeSessionInfo({
    actual_cost_usd: 0.5,
    id: 's2',
    input_tokens: 5000,
    last_active: 200,
    output_tokens: 1000,
    started_at: 250
  })
  const s3 = makeSessionInfo({
    actual_cost_usd: 0.01,
    id: 's3',
    input_tokens: 10,
    last_active: 100,
    output_tokens: 5,
    started_at: 50
  })
  const dots: Record<string, SessionDotState> = { s1: 'idle', s2: 'unread', s3: 'working' }

  it('filters sessions by selected status buckets (folding background/stalled into working)', () => {
    expect(filterPortalSessions([s1, s2, s3], [], dots).map(s => s.id)).toEqual(['s1', 's2', 's3'])
    expect(filterPortalSessions([s1, s2, s3], ['unread', 'working'], dots).map(s => s.id)).toEqual(['s2', 's3'])
    expect(filterPortalSessions([s1, s2, s3], ['working'], { s1: 'background', s2: 'idle', s3: 'stalled' }).map(s => s.id)).toEqual([
      's1',
      's3'
    ])
  })

  it('F8 keeps drafts first, treats a missing activity as creation and orders ties without the drag rank', () => {
    const draft = makeSessionInfo({ id: 'draft', provisional: true })
    const fallback = makeSessionInfo({ id: 'fallback', started_at: 400, last_active: 0 })
    const tied = makeSessionInfo({ id: 'tie', started_at: 200, last_active: 300 })
    const rows = [s1, fallback, draft, tied]
    for (const mode of ['updated', 'created'] as const) {
      expect.soft(sortPortalSessionsForView(rows, mode, dots).map(s => s.id)).toEqual(['draft', 'fallback', 'tie', 's1'])
    }
  })

  it('F8 orders by activity even with a stored arrangement, and keeps Manual stable after new activity', () => {
    const order = { at: 210_000, ids: ['s3', 's1', 's2'] }
    const rows = [s3, s2, s1]
    expect.soft(sortPortalSessionsForView(rows, 'updated', dots, order).map(s => s.id)).toEqual(['s1', 's2', 's3'])
    expect.soft(sortPortalSessionsForView(rows, 'created', dots, order).map(s => s.id)).toEqual(['s2', 's1', 's3'])
    expect.soft(sortPortalSessionsForView(rows, 'manual', dots, order).map(s => s.id)).toEqual(order.ids)
    expect(rows.map(s => s.id)).toEqual(['s3', 's2', 's1'])
  })

  it('sorts sessions by created, status, tokens, and cost while preserving drag order in Manual', () => {
    expect(sortPortalSessionsForView([s1, s2, s3], 'created', dots).map(s => s.id)).toEqual(['s2', 's1', 's3'])
    expect(sortPortalSessionsForView([s1, s2, s3], 'status', dots).map(s => s.id)).toEqual(['s3', 's2', 's1'])
    expect(sortPortalSessionsForView([s1, s2, s3], 'tokens', dots).map(s => s.id)).toEqual(['s2', 's1', 's3'])
    expect(sortPortalSessionsForView([s1, s2, s3], 'cost', dots).map(s => s.id)).toEqual(['s2', 's1', 's3'])
    expect(
      sortPortalSessionsForView([s1, s2, s3], 'manual', dots, { at: 500_000, ids: ['s3', 's1', 's2'] }).map(s => s.id)
    ).toEqual(['s3', 's1', 's2'])
  })
})

describe('PortalFilterMenu & PortalActiveFilterBar (HADESK-247)', () => {
  it('sets sort order, status filters, and archived toggle while updating the active bar and resetting cleanly', async () => {
    render(
      <RootTooltipProvider>
        <PortalFilterMenu />
        <PortalActiveFilterBar />
      </RootTooltipProvider>
    )

    const toggle = screen.getByRole('button', { name: en.sidebar.filter.filters })
    expect(toggle.getAttribute('data-active')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()

    openMenu()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: en.sidebar.filter.created }))
    expect($portalOrdering.get()).toBe('created')
    expect($sidebarOrdering.get()).toBe('updated')

    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: en.sidebar.filter.unread }))
    expect($sidebarStatusFilter.get()).toEqual(['unread'])

    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: en.sidebar.filter.archived }))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(toggle.getAttribute('data-active')).toBe('true')
    const bar = screen.getByRole('status')
    expect(bar.textContent).toContain(en.sidebar.filter.archived)
    expect(bar.textContent).toContain(en.sidebar.filter.unread)
    expect(bar.textContent).toContain(en.sidebar.filter.created)
    fireEvent.click(screen.getByRole('button', { name: en.sidebar.filter.resetToDefaults }))
    expect($portalOrdering.get()).toBe('updated')
    expect($sidebarStatusFilter.get()).toEqual([])
    expect($sidebarShowArchived.get()).toBe(false)
    expect(toggle.getAttribute('data-active')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('hides Cost ordering until at least one loaded session reports spend', async () => {
    render(
      <RootTooltipProvider>
        <PortalFilterMenu />
      </RootTooltipProvider>
    )

    openMenu()
    expect(screen.queryByRole('menuitemradio', { name: en.sidebar.filter.cost })).toBeNull()

    $sessions.set([makeSessionInfo({ actual_cost_usd: 0.25, id: 'paid' })])
    expect(await screen.findByRole('menuitemradio', { name: en.sidebar.filter.cost })).toBeTruthy()
  })

  it('keeps reset reachable from the active bar even when set externally', () => {
    setPortalOrdering('tokens')
    setSidebarShowArchived(true)

    render(
      <RootTooltipProvider>
        <PortalFilterMenu />
        <PortalActiveFilterBar />
      </RootTooltipProvider>
    )

    expect(screen.getByRole('button', { name: en.sidebar.filter.filters }).getAttribute('data-active')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: en.sidebar.filter.resetToDefaults }))
    expect($portalOrdering.get()).toBe('updated')
    expect($sidebarShowArchived.get()).toBe(false)
  })

  it('F8 can select Created and reset without discarding Classic manual mode', async () => {
    setSidebarOrdering('manual')
    render(<RootTooltipProvider><PortalFilterMenu /></RootTooltipProvider>)
    openMenu()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: en.sidebar.filter.created }))
    expect($portalOrdering.get()).toBe('created')
    expect.soft($sidebarOrdering.get()).toBe('manual')
    resetPortalSidebarFilters()
    expect($sidebarOrdering.get()).toBe('manual')
  })

  it('treats Classic manual ordering as default updated in Redesign without showing a phantom bar or wiping it on reset', () => {
    setSidebarOrdering('manual')

    render(
      <RootTooltipProvider>
        <PortalFilterMenu />
        <PortalActiveFilterBar />
      </RootTooltipProvider>
    )

    expect(screen.getByRole('button', { name: en.sidebar.filter.filters }).getAttribute('data-active')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    resetPortalSidebarFilters()
    expect($sidebarOrdering.get()).toBe('manual')
  })
})

describe('Portal sidebar pin ordering and owner selection', () => {
  const { mount, resume, setup, teardown } = portalSidebarFixture()
  beforeEach(setup)
  afterEach(teardown)

  it('projects the same confirmed pins after changing agent without promoting scoped cache hints', () => {
    const air = makeSessionInfo({ connection_id: 'local', id: 'air-tip', _lineage_root_id: 'root',
      pinned: 1 as unknown as boolean, profile: 'default', started_at: 3000, title: 'Air plan' })
    const max = makeSessionInfo({ connection_id: 'max', id: 'max-tip', _lineage_root_id: 'root',
      pinned: true, profile: 'default', started_at: 2000, title: 'Max plan' })
    const old = makeSessionInfo({ connection_id: 'local', id: 'old', profile: 'default', title: 'Old hint' })
    $apiRequestScope.set({ connectionId: 'local', profile: 'default' })
    $pinnedSessionIds.set(['old', 'root'])
    $sessions.set([max, old, air])
    mount()

    const pins = () => within(screen.getByRole('region', { name: 'Pinned' }))
      .queryAllByText(/^(Air plan|Max plan|Old hint)$/).map(node => node.textContent)
    expect(pins()).toEqual(['Air plan', 'Max plan'])
    act(() => {
      $apiRequestScope.set({ connectionId: 'max', profile: 'default' })
      $pinnedSessionIds.set(['root'])
      $sessions.set([air, max, old])
    })
    expect(pins()).toEqual(['Air plan', 'Max plan'])
  })

  it('preserves the shelf pin slot and uses the Recents tip when its pin flag is omitted', () => {
    const source = (connectionId: string, installId: string) =>
      ({ connectionId, installId, kind: 'remote', label: connectionId, reachable: true }) as const
    $fleetRoster.set({ sources: [source('local', 'air'), source('air-ssh', 'air'), source('max', 'max')], agents: [] })
    $apiRequestScope.set({ connectionId: 'local', profile: 'default' })
    const shelf = makeSessionInfo({
      id: 'root', connection_id: 'local', profile: 'default', pinned: true, title: 'Air root', started_at: 10
    })
    const tip = makeSessionInfo({
      id: 'tip', _lineage_root_id: 'root', profile: 'default', title: 'Air tip', started_at: 15
    })
    expect(tip).not.toHaveProperty('pinned')
    const other = makeSessionInfo({ id: 'other', connection_id: 'max', pinned: true, title: 'Other pin', started_at: 20 })
    const controls = [
      { ...tip, connection_id: 'max', title: 'Machine twin' },
      { ...tip, connection_id: 'local', profile: 'research', title: 'Profile twin' },
      { ...tip, connection_id: 'air-ssh', title: 'Other route' }
    ]
    const pins = () => within(screen.getByRole('region', { name: 'Pinned' }))
    const titles = () => pins().getAllByText(/^(Air root|Air tip|Other pin|Machine twin|Profile twin|Other route)$/)
      .map(node => node.textContent)
    const shelfKey = agentSidebarKey({ connectionId: 'local', profile: 'default' })
    $portalNonExplicitShelfSessions.set({ [shelfKey]: [shelf] })
    $sessions.set([other])
    mount()
    expect(titles()).toEqual(['Other pin', 'Air root'])
    fireEvent.keyDown(pins().getByText('Air root').closest('button')!, { altKey: true, key: 'ArrowUp' })
    expect(titles()).toEqual(['Air root', 'Other pin'])

    act(() => $sessions.set([other, tip, ...controls]))
    expect(titles()).toEqual(['Air tip', 'Other pin'])
    fireEvent.click(pins().getByText('Air tip'))
    expect(resume).toHaveBeenCalledWith('tip', expect.objectContaining({ profile: 'default', title: 'Air tip' }))

    act(() => $sessions.set([other, { ...tip, hidden: true }, ...controls]))
    expect(titles()).toEqual(['Other pin'])
    act(() => {
      $portalNonExplicitShelfSessions.set({ [shelfKey]: [{ ...shelf, hidden: true }] })
      $sessions.set([other, tip, ...controls])
    })
    expect(titles()).toEqual(['Other pin'])
  })

  it.each([false, 0])('does not restore a shelf pin after Recents confirms unpin with %s', unpinned => {
    const tip = makeSessionInfo({ id: 'tip', connection_id: 'local', _lineage_root_id: 'root', title: 'Air tip' })
    const shelf = { ...tip, id: 'root', pinned: true, title: 'Air root' }
    const shelfKey = agentSidebarKey({ connectionId: 'local', profile: 'default' })
    $portalNonExplicitShelfSessions.set({ [shelfKey]: [shelf] })
    $sessions.set([tip])
    mount()
    const pinnedTip = () => screen.queryByRole('region', { name: 'Pinned' })

    act(() => $sessions.set([{ ...tip, pinned: unpinned as boolean }]))
    expect(pinnedTip()).toBeNull()
    act(() => $portalNonExplicitShelfSessions.set({ [shelfKey]: [{ ...shelf }] }))
    expect(pinnedTip()).toBeNull()
    act(() => $sessions.set([tip]))
    expect(pinnedTip()).toBeNull()
    act(() => $sessions.set([]))
    expect(pinnedTip()).toBeNull()
    act(() => $sessions.set([{ ...tip, pinned: true }]))
    expect(within(pinnedTip()!).getByText('Air tip')).toBeTruthy()
  })

  // HADESK-486: one gateway saved under a direct address and an SSH connection lists every chat
  // through both, so each pinned chat showed twice in Pinned.
  it('lists a pinned chat once when two connections reach the same gateway', () => {
    const source = (connectionId: string, installId: string) =>
      ({ connectionId, installId, kind: 'remote', label: connectionId, reachable: true }) as const
    $fleetRoster.set({
      sources: [source('lan-direct', 'gw-lan'), source('lan-ssh', 'gw-lan'), source('studio', 'gw-studio')],
      agents: []
    })
    const pinnedRow = (connection_id: string, title: string) =>
      makeSessionInfo({ id: 'shared-id', connection_id, pinned: true, profile: 'default', title })
    $sessions.set([
      pinnedRow('lan-direct', 'Release plan'),
      pinnedRow('lan-ssh', 'Release plan'),
      // The same stored id on another gateway is another chat.
      pinnedRow('studio', 'Studio plan')
    ])
    mount()

    const pinned = within(screen.getByRole('region', { name: 'Pinned' }))
    expect(pinned.getAllByText('Release plan')).toHaveLength(1)
    expect(pinned.getAllByText('Studio plan')).toHaveLength(1)
  })

  it('F8 ranks each visible root by its own date even if its branch is newest', () => {
    $sessions.set([
      makeSessionInfo({ id: 'fork', _branched_from: 'root', parent_session_id: 'root', title: 'Child', started_at: 500, last_active: 500 }),
      makeSessionInfo({ id: 'sibling', title: 'Root recent', started_at: 300, last_active: 300 }),
      makeSessionInfo({ id: 'root', title: 'Root older', started_at: 100, last_active: 100 })
    ])
    mount()
    expect(screen.getAllByText(/^Root /).map(el => el.textContent)).toEqual(['Root recent', 'Root older'])
  })

  it('F8 shows the selected date on pins and chats, and restores a separate Manual arrangement', async () => {
    stubMenuDomApis()
    const rows = [true, false].flatMap(pinned => ['old', 'middle', 'new'].map((name, i) => {
      const id = `${pinned ? 'pin' : 'chat'}-${name}`
      return makeSessionInfo({ id, title: id, profile: 'default', pinned,
        started_at: [100, 200, 300][i], last_active: [500, 210, 310][i] })
    }))
    $sessions.set(rows)
    mount()
    const names = (prefix: string) => screen.getAllByText(new RegExp(`^${prefix}-`)).map(el => el.textContent!.split('-')[1])
    const stamp = (id: string) => screen.getByText(id).closest('[data-session-key]')?.querySelector('time')?.dateTime
    const choose = async (name: string) => fireEvent.click(await screen.findByRole('menuitemradio', { name }))
    expect(names('pin')).toEqual(['old', 'new', 'middle'])
    fireEvent.keyDown(screen.getByText('pin-middle').closest('button')!, { altKey: true, key: 'ArrowUp' })
    expect(names('pin')).toEqual(['old', 'middle', 'new'])
    fireEvent.pointerDown(document.querySelector('[data-slot="portal-sidebar-filter-toggle"]')!, { button: 0, ctrlKey: false })
    await choose('Created')
    for (const prefix of ['pin', 'chat']) {
      expect.soft(names(prefix)).toEqual(['new', 'middle', 'old'])
      expect.soft(stamp(`${prefix}-old`)).toBe(new Date(100_000).toISOString())
    }
    await choose('Updated')
    for (const prefix of ['pin', 'chat']) {
      expect.soft(names(prefix)).toEqual(['old', 'new', 'middle'])
      expect.soft(stamp(`${prefix}-old`)).toBe(new Date(500_000).toISOString())
    }
    expect(screen.queryByRole('menuitemradio', { name: 'Manual' })).toBeTruthy()
    await choose('Manual')
    expect(names('pin')).toEqual(['old', 'middle', 'new'])
  })

  it('keeps manual Portal pin order across partial loads, compression and a gateway switch without reordering Classic', () => {
    const pin = (connection_id: string, profile: string, id: string, title: string, started_at: number) =>
      makeSessionInfo({ connection_id, profile, id, title, started_at, pinned: true, _lineage_root_id: 'same-root' })
    const air = pin('local', 'default', 'air-tip', 'Air plan', 3000)
    const max = pin('max', 'default', 'max-tip', 'Max plan', 1000)
    const research = pin('max', 'research', 'max-research-tip', 'Research plan', 2000)
    const classicOrder = ['classic-only', 'same-root']
    $pinnedSessionIds.set(classicOrder)
    $apiRequestScope.set({ connectionId: 'local', profile: 'default' })
    $sessions.set([air, research, max])
    const view = mount()
    const pins = () => within(screen.getByRole('region', { name: 'Pinned' }))
    const titles = () => pins().getAllByText(/^(Air|Max|Research) plan$/).map(node => node.textContent)
    const moveUp = (title: string) => fireEvent.keyDown(pins().getByText(title).closest('button')!, {
      altKey: true, key: 'ArrowUp'
    })

    expect(titles()).toEqual(['Air plan', 'Research plan', 'Max plan'])
    moveUp('Max plan')
    expect(titles()).toEqual(['Air plan', 'Max plan', 'Research plan'])
    moveUp('Max plan')
    expect(titles()).toEqual(['Max plan', 'Air plan', 'Research plan'])

    act(() => $sessions.set([research, max]))
    expect(titles()).toEqual(['Max plan', 'Research plan'])
    moveUp('Research plan')
    expect(titles()).toEqual(['Research plan', 'Max plan'])

    view.unmount()
    $apiRequestScope.set({ connectionId: 'max', profile: 'default' })
    $sessions.set([research, { ...air, id: 'air-new-tip' }, max])
    mount()
    expect(titles()).toEqual(['Research plan', 'Air plan', 'Max plan'])
    expect($pinnedSessionIds.get()).toBe(classicOrder)
    const stored = window.localStorage.getItem('hermes.desktop.portalSidebar.pinOrder.v1')
    expect(stored && JSON.parse(stored).map((key: string) => JSON.parse(key))).toEqual([
      ['max', 'research', 'same-root'],
      ['local', 'default', 'same-root'],
      ['max', 'default', 'same-root']
    ])
  })

  it('keeps a manual pin slot when the known alternate route is all that answered', () => {
    const source = (connectionId: string, installId: string) =>
      ({ connectionId, installId, kind: 'remote', label: connectionId, reachable: true }) as const
    $apiRequestScope.set({ connectionId: 'direct', profile: 'default' })
    $fleetRoster.set({ agents: [], sources: [source('direct', 'one'), source('ssh', 'one'), source('other', 'two')] })
    const direct = makeSessionInfo({ connection_id: 'direct', id: 'first', title: 'Alias plan', pinned: true, started_at: 10 })
    const other = makeSessionInfo({ connection_id: 'other', id: 'second', title: 'Other plan', pinned: true, started_at: 20 })
    const ssh = { ...direct, connection_id: 'ssh' }
    $sessions.set([other, direct, ssh])
    mount()
    const pins = within(screen.getByRole('region', { name: 'Pinned' }))
    const titles = () => pins.getAllByText(/^(Alias|Other) plan$/).map(node => node.textContent)
    expect(titles()).toEqual(['Other plan', 'Alias plan'])
    fireEvent.keyDown(pins.getByText('Alias plan').closest('button')!, { altKey: true, key: 'ArrowUp' })
    expect(titles()).toEqual(['Alias plan', 'Other plan'])

    act(() => $sessions.set([other, ssh]))
    expect(titles()).toEqual(['Alias plan', 'Other plan'])
    fireEvent.keyDown(pins.getByText('Other plan').closest('button')!, { altKey: true, key: 'ArrowUp' })
    act(() => $sessions.set([other, direct]))
    expect(titles()).toEqual(['Other plan', 'Alias plan'])
  })

  it('keeps a pinned chat whose first copy sits under a hidden agent', () => {
    const source = (connectionId: string) =>
      ({ connectionId, installId: 'gw-lan', kind: 'remote', label: connectionId, reachable: true }) as const
    $fleetRoster.set({ sources: [source('lan-direct'), source('lan-ssh')], agents: [] })
    $hiddenSidebarAgents.set([agentSidebarKey({ connectionId: 'lan-direct', profile: 'default' })])
    $sessions.set(
      ['lan-direct', 'lan-ssh'].map(connection_id =>
        makeSessionInfo({ id: 'shared-id', connection_id, pinned: true, profile: 'default', title: 'Release plan' })
      )
    )
    mount()

    expect(within(screen.getByRole('region', { name: 'Pinned' })).getAllByText('Release plan')).toHaveLength(1)
  })

  it('lists the reachable copy of a pinned chat when its other connection is offline', () => {
    $fleetRoster.set({
      sources: [
        { connectionId: 'lan-direct', installId: 'gw-lan', kind: 'remote', label: 'direct', reachable: false },
        { connectionId: 'lan-ssh', installId: 'gw-lan', kind: 'remote', label: 'ssh', reachable: true }
      ],
      agents: []
    })
    const copy = (connection_id: string, title: string) =>
      makeSessionInfo({ id: 'shared-id', connection_id, pinned: true, profile: 'default', title })
    $sessions.set([copy('lan-direct', 'Stale copy'), copy('lan-ssh', 'Live copy')])
    mount()

    const pinned = within(screen.getByRole('region', { name: 'Pinned' }))
    expect(pinned.getByText('Live copy')).toBeTruthy()
    expect(pinned.queryByText('Stale copy')).toBeNull()
  })

  // The one pin left must open: the click guard refuses a copy on another route than the open tile,
  // and a signed-out connection answers its list but cannot open the chat.
  it.each([
    {
      name: 'the route its open tile uses',
      owner: 'lan-direct',
      sources: { 'lan-direct': {}, 'lan-ssh': {} },
      openOn: 'lan-ssh'
    },
    {
      name: 'a signed-in route over a signed-out one',
      owner: 'cloud',
      sources: { cloud: { needsSignIn: true }, 'lan-ssh': {} },
      openOn: undefined
    }
  ])('keeps the pinned copy that opens: $name', ({ owner, sources, openOn }) => {
    $apiRequestScope.set({ connectionId: owner, profile: null })
    $fleetRoster.set({
      sources: Object.entries(sources).map(([connectionId, extra]) => ({
        connectionId,
        installId: 'gw-lan',
        kind: 'remote',
        label: connectionId,
        reachable: true,
        ...extra
      })),
      agents: []
    })
    $sessions.set(
      Object.keys(sources).map(connection_id =>
        makeSessionInfo({ id: 'shared-id', connection_id, pinned: true, profile: 'default', title: `Plan via ${connection_id}` })
      )
    )

    if (openOn) {
      $sessionTiles.set([{ storedSessionId: 'shared-id', ownerRoute: { connectionId: openOn, profile: 'default' } }])
    }

    mount()

    const pinned = within(screen.getByRole('region', { name: 'Pinned' }))
    fireEvent.click(pinned.getByText('Plan via lan-ssh'))
    expect(pinned.queryByText(/Plan via (lan-direct|cloud)/)).toBeNull()
    expect(resume).toHaveBeenCalledWith('shared-id', expect.objectContaining({ connection_id: 'lan-ssh' }))
  })
})
