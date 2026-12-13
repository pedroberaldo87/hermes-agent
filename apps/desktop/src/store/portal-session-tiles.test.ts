// @vitest-environment jsdom
// Transform the store graph during collection, not during the first launch
// assertion. boot() below still reloads the store after seeding each scenario.
import './session-states'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type * as PortalSearch from '@/app/chat/sidebar/use-simplified-session-search'
import type * as SessionHistory from '@/app/shell/session-history'
import type { DesktopConnectionsRegistry, HermesConnection } from '@/global'

import type * as SessionStore from './session'

// Session-visit history entries are covered by shell/session-history tests; this spec asserts routing only.
vi.mock('@/app/shell/session-history', async importOriginal => ({
  ...(await importOriginal<typeof SessionHistory>()),
  noteSessionVisit: vi.fn()
}))

const legacyKey = 'hermes.desktop.sessionTiles.v2'
const portalKey = 'hermes.desktop.portalSessionTiles.v1'
const ownerHintsKey = 'hermes.desktop.sessionOwnerHints.v1'
const local = { connectionId: 'local', mode: 'local', profile: 'default', registryScoped: true } as HermesConnection
const max = { connectionId: 'max', mode: 'remote', profile: 'default', registryScoped: true } as HermesConnection
const localOwner = { connectionId: 'local', profile: 'default' }
const maxOwner = { connectionId: 'max', profile: 'default' }
const registry: DesktopConnectionsRegistry = {
  connections: [
    { id: 'local', kind: 'local', label: 'Air', tokenPreview: null, tokenSet: false },
    { id: 'max', kind: 'remote', label: 'Max', tokenPreview: null, tokenSet: false }
  ],
  primary: 'max',
  secureTokenStorage: true,
  version: 2
}
const airOnly = { ...registry, connections: [registry.connections[0]!], primary: 'local' }

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState(null, '', '/?shell=redesign')
})

async function boot(
  connection: HermesConnection,
  discovered: DesktopConnectionsRegistry | null = registry,
  beforeDiscovery?: (session: typeof SessionStore) => void
) {
  vi.resetModules()
  const profile = await import('./profile')
  const session = await import('./session')
  const registryState = await import('./connection-registry-state')
  const states = await import('./session-states')
  profile.$activeGatewayProfile.set('default')
  session.setConnection(connection)
  beforeDiscovery?.(session)
  registryState.$connectionsRegistry.set(discovered)
  return { profile, registryState, session, states }
}

const ids = ({ states }: Awaited<ReturnType<typeof boot>>) => states.$sessionTiles.get().map(t => t.storedSessionId)

const tile = (storedSessionId: string, ownerRoute: typeof localOwner, extra = {}) => ({
  dir: 'center' as const, ownerRoute, storedSessionId, ...extra
})

async function installPanes(app: Awaited<ReturnType<typeof boot>>) {
  const tree = await import('@/components/pane-shell/tree/store')
  const model = await import('@/components/pane-shell/tree/model')
  const { registry: panes } = await import('@/contrib/registry')
  const { paneMirror } = await import('@/app/chat/pane-mirror')
  const { $focusedStoredSessionId } = await import('./session-focus')
  panes.register({ area: 'panes', data: { placement: 'main', uncloseable: true }, id: 'workspace',
    render: () => null, title: 'Chat' })
  paneMirror({ source: app.states.$sessionTiles, key: item => item.storedSessionId, prefix: 'session-tile',
    dir: item => item.dir, anchor: item => item.anchor, before: item => item.before, minWidth: '10rem',
    title: id => id, render: () => null, close: app.states.closeSessionTile })()
  tree.watchContributedPanes()
  tree.declareDefaultTree(model.group(['workspace'], { active: 'workspace', id: 'main' }))
  return { ...app, ...tree, ...model, $focusedStoredSessionId }
}

describe('Portal main-window mixed session strip', () => {
  // getConnection() names the sole local entry, but unlike getConnectionFor()
  // it does not set registryScoped. There need not be a second publication.
  it.each(['primary', 'last-used'] as const)('migrates on the resolved local Desktop launch (%s) without a scoped redial', async launchMode => {
    const raw = JSON.stringify({ default: [tile('known-max', maxOwner), { storedSessionId: 'old', dir: 'left' }] })
    window.localStorage.setItem(legacyKey, raw)
    const app = await boot({ mode: 'local', connectionId: 'local', profile: 'default' } as HermesConnection, null)
    expect(window.localStorage.getItem(portalKey)).toBeNull()
    app.registryState.$connectionsRegistry.set({ ...registry, launchMode,
      primary: launchMode === 'primary' ? 'local' : 'max', lastUsed: launchMode === 'primary' ? 'max' : 'local' })
    expect(JSON.parse(window.localStorage.getItem(portalKey) ?? 'null')).toMatchObject({
      blockedIds: ['old'], missingOwnerIds: ['old'], tiles: [{ storedSessionId: 'known-max', ownerRoute: maxOwner }]
    })
    expect(ids(app)).toEqual(['known-max'])
    expect(app.states.sessionOwnerOpenable('old', localOwner)).toBe(false)
    expect(window.localStorage.getItem(legacyKey)).toBe(raw)
  })

  it('waits for a matching launch route rather than importing through an inferred temporary descriptor', async () => {
    const raw = JSON.stringify({ default: [tile('air-private', localOwner)], 'conn:max::default': [tile('max-private', maxOwner)] })
    window.localStorage.setItem(legacyKey, raw)
    const air = { ...local, registryScoped: false }
    const app = await boot(air, { ...registry, primary: 'local', launchMode: 'last-used', lastUsed: 'max' })
    expect(window.localStorage.getItem(portalKey)).toBeNull()
    app.registryState.$connectionsRegistry.set(registry)
    expect(window.localStorage.getItem(portalKey)).toBeNull()
    app.session.setConnection({ ...max, registryScoped: false })
    expect(window.localStorage.getItem(portalKey)).toBeNull()
    app.session.setConnection({ ...air, profile: 'other' })
    app.registryState.$connectionsRegistry.set({ ...registry, primary: 'local' })
    expect(window.localStorage.getItem(portalKey)).toBeNull()
    app.session.setConnection({ ...air, connectionId: undefined })
    expect(window.localStorage.getItem(portalKey)).toBeNull()
    app.session.setConnection(max)
    expect(ids(app)).toEqual(['max-private'])
    expect(window.localStorage.getItem(legacyKey)).toBe(raw)
  })

  it.each([
    { from: local, other: maxOwner, label: 'Max tab saved with Air active' },
    { from: max, other: localOwner, label: 'Air tab saved with Max active' }
  ])('reopens $label through the actual tile reader', async ({ from, other }) => {
    const first = await boot(from)
    first.states.openSessionTile('cross-machine', 'center', 'workspace', null, {
      ownerRoute: other, workspaceMode: 'sessions'
    })
    expect(ids(first)).toEqual(['cross-machine'])
    const after = await boot(from)
    expect(after.states.$sessionTiles.get()).toEqual([expect.objectContaining({
      anchor: 'workspace', before: null, dir: 'center', ownerRoute: other, storedSessionId: 'cross-machine'
    })])
  })

  it('imports the visible set first, adds known mixed entries, and never imports again after an explicit close', async () => {
    const raw = JSON.stringify({
      default: [tile('air-extra-on-air', maxOwner), tile('same-air', localOwner, { dir: 'left' })],
      'conn:max::default': [tile('max-first', maxOwner), tile('same-air', localOwner, { dir: 'right' }),
        tile('unknown', { connectionId: 'orphan', profile: 'default' })],
      inactive: [tile('inactive', { connectionId: 'local', profile: 'inactive' })],
      'conn:orphan::default': [tile('orphan-bucket', maxOwner)]
    })
    window.localStorage.setItem(legacyKey, raw)
    const { stashSessionDraft } = await import('./composer')
    stashSessionDraft('same-air', 'unsent from Air', [])
    const first = await boot(max)
    expect(ids(first)).toEqual(['max-first', 'same-air', 'air-extra-on-air'])
    expect((await import('./composer')).takeSessionDraft('same-air').text).toBe('unsent from Air')
    expect(first.states.$sessionTiles.get()[1]?.dir).toBe('right')
    expect(window.localStorage.getItem(legacyKey)).toBe(raw)
    first.session.setConnection(local)
    first.profile.$activeGatewayProfile.set('changed')
    expect(ids(first)).toEqual(['max-first', 'same-air', 'air-extra-on-air'])
    first.states.closeSessionTile('same-air')
    expect(window.localStorage.getItem(legacyKey)).toBe(raw)
    expect(ids(await boot(local))).toEqual(['max-first', 'air-extra-on-air'])
    expect(ids(await boot(max))).toEqual(['max-first', 'air-extra-on-air'])
  })

  it('does not overwrite the new strip while discovery is incomplete', async () => {
    const first = await boot(max)
    first.states.openSessionTile('air', 'center', 'workspace', null, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    const saved = window.localStorage.getItem(portalKey)
    expect(saved).not.toBeNull()
    const pending = await boot(max, { ...registry, connections: [registry.connections[1]!] })
    pending.states.closeSessionTile('not-open')
    expect(window.localStorage.getItem(portalKey)).toBe(saved)
    pending.registryState.$connectionsRegistry.set(registry)
    expect(ids(pending)).toEqual(['air'])
  })

  it('recovers a routeless v2 tile from its exact owner hint, not from the window bucket', async () => {
    const raw = JSON.stringify({
      'conn:max::default': [tile('max-first', maxOwner), {
        storedSessionId: 'air-legacy', dir: 'left', anchor: 'workspace', before: null, ownerProfile: 'default'
      }]
    })
    window.localStorage.setItem(legacyKey, raw)
    window.localStorage.setItem(ownerHintsKey, JSON.stringify([['air-legacy', localOwner]]))
    const { stashSessionDraft } = await import('./composer')
    stashSessionDraft('air-legacy', 'unsent from Air', [])

    const first = await boot(max)
    expect(ids(first)).toEqual(['max-first', 'air-legacy'])
    expect(first.states.$sessionTiles.get()[1]).toMatchObject({
      anchor: 'workspace', before: null, dir: 'left', ownerRoute: localOwner
    })
    window.localStorage.removeItem(ownerHintsKey)
    const reloaded = await boot(local)
    expect(ids(reloaded)).toEqual(['max-first', 'air-legacy'])
    expect(reloaded.states.sessionTileOwnerRoute('air-legacy')).toEqual(localOwner)
    expect((await import('./composer')).takeSessionDraft('air-legacy').text).toBe('unsent from Air')
    expect(window.localStorage.getItem(legacyKey)).toBe(raw)
  })

  it('keeps unresolved legacy tiles private across resaves and late owner or alias evidence', async () => {
    const raw = JSON.stringify({
      default: [
        { storedSessionId: 'unknown-root', dir: 'right', ownerProfile: 'default' },
        { storedSessionId: 'profile-conflict', dir: 'right', ownerProfile: 'work' },
        { storedSessionId: 'two-owners', dir: 'right' },
        { storedSessionId: 'legacy-twin', dir: 'right' },
        { storedSessionId: 'alias-root', dir: 'right' }
      ],
      'conn:max::default': [tile('max-private', maxOwner)],
      'conn:max::work': [tile('legacy-twin', { ...maxOwner, profile: 'work' })]
    })
    window.localStorage.setItem(legacyKey, raw)
    window.localStorage.setItem(ownerHintsKey, JSON.stringify([
      ['profile-conflict', localOwner], ['two-owners', localOwner], ['two-owners', maxOwner],
      ['legacy-twin', localOwner], ['alias-root', localOwner]
    ]))
    const first = await boot(local, registry, session => session.setSessions([
      { connection_id: 'local', profile: 'default', id: 'alias-tip', _lineage_root_id: 'alias-root' } as never,
      { connection_id: 'max', profile: 'default', id: 'alias-tip' } as never
    ]))
    expect(ids(first)).toEqual([])
    for (const id of ['unknown-root', 'profile-conflict', 'two-owners', 'legacy-twin', 'alias-root']) {
      expect.soft(first.states.sessionOwnerOpenable(id, localOwner)).toBe(false)
      expect.soft(first.states.sessionOwnerOpenable(id, maxOwner)).toBe(false)
    }
    first.session.setSessionOwnerHint('unknown-root', localOwner)
    first.session.setSessions([{
      connection_id: 'local', profile: 'default', id: 'unknown-tip', _lineage_root_id: 'unknown-root'
    } as never])
    expect.soft(first.states.sessionOwnerOpenable('unknown-tip', localOwner)).toBe(false)
    first.states.openSessionTile('unknown-tip', 'center', 'workspace', null, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    first.states.openSessionTile('new-air', 'center', 'workspace', null, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    expect.soft(ids(first)).toEqual(['new-air'])
    expect.soft(ids(await boot(local))).toEqual(['new-air'])
    expect(window.localStorage.getItem(legacyKey)).toBe(raw)
  })

  it('GA2 admits an explicitly opened exact live Air row after an unresolved migration', async () => {
    const id = 'late-exact-air'
    const raw = JSON.stringify({ default: [{ storedSessionId: id, dir: 'left' }] })
    window.localStorage.setItem(legacyKey, raw)
    await boot(max)
    const app = await boot(max)
    app.session.setSessions([{ id, connection_id: 'local', profile: 'default' } as never])
    expect(ids(app)).toEqual([])
    const { canOpenSessionOwner } = await import('./session-owner-open')
    const { openSession } = await import('@/app/open-session')
    const navigate = vi.fn()
    const probe = vi.spyOn(await import('@/api/client'), 'hermesApi').mockImplementation(async request => ({
      session_id: id, exists: request.connectionId === 'local'
    }))
    expect.soft(canOpenSessionOwner(id, localOwner, 'preview')).toBe(true)
    expect(app.states.sessionOwnerOpenable(id, localOwner)).toBe(false)
    openSession(id, navigate, 'stack', { workspaceMode: 'sessions', ownerRoute: localOwner })
    expect(ids(app)).toEqual([])
    app.states.openSessionTile(id, 'center', undefined, undefined, { workspaceMode: 'sessions', ownerRoute: localOwner })
    expect(ids(app)).toEqual([])
    expect(probe).not.toHaveBeenCalled()
    await openSession(id, navigate, 'tab', { workspaceMode: 'sessions', ownerRoute: localOwner })
    expect.soft(probe.mock.calls.map(([r]) => [r.connectionId, r.path]).sort()).toEqual(['local', 'max'].map(key =>
      [key, `/api/sessions/${id}/mutation-snapshot?profile=default`]))
    probe.mockRestore()
    expect.soft(app.states.sessionTileOwnerRoute(id)).toEqual(localOwner)
    expect.soft(app.states.$sessionTiles.get()[0]).toMatchObject({ dir: 'center', storedSessionId: id })
    expect(navigate).not.toHaveBeenCalled()
    expect(window.localStorage.getItem(legacyKey)).toBe(raw)
    const reloaded = await boot(max)
    expect(reloaded.states.sessionTileOwnerRoute(id)).toEqual(localOwner)
    expect(reloaded.states.sessionOwnerOpenable(id, maxOwner)).toBe(false)
  })

  it('GA2 does not claim a bare key with foreign or unproven draft, runtime, alias or owners', async () => {
    const candidates = ['draft', 'attachments', 'queue', 'runtime', 'root', 'twin', 'conflicting-hints', 'private-twin']
    window.localStorage.setItem(legacyKey, JSON.stringify({
      default: candidates.map(storedSessionId => ({ storedSessionId, dir: 'left' })),
      'conn:max::work': [tile('private-twin', { ...maxOwner, profile: 'work' })]
    }))
    window.localStorage.setItem(ownerHintsKey, JSON.stringify([
      ['conflicting-hints', localOwner], ['conflicting-hints', maxOwner]
    ]))
    const app = await boot(local)
    const { stashSessionDraft, takeSessionDraft } = await import('./composer')
    const { enqueueQueuedPrompt, getQueuedPrompts } = await import('./composer-queue')
    const attachment = { id: 'foreign-attachment', name: 'foreign.txt' } as never
    stashSessionDraft('draft', 'unproven draft', [])
    stashSessionDraft('attachments', '', [attachment])
    enqueueQueuedPrompt('queue', { text: 'unproven queued prompt', attachments: [] })
    const { createClientSessionState } = await import('@/lib/chat-runtime')
    app.states.publishSessionState('old-runtime', { ...createClientSessionState('runtime'), owner: maxOwner })
    app.session.setSessions([
      ...candidates.filter(id => id !== 'root').map(id => ({ id, connection_id: 'local', profile: 'default' })),
      { id: 'tip', _lineage_root_id: 'root', connection_id: 'local', profile: 'default' },
      { id: 'twin', connection_id: 'max', profile: 'default' }
    ] as never)
    const { openSession } = await import('@/app/open-session')
    const navigate = vi.fn()
    for (const id of [...candidates, 'tip']) {
      openSession(id, navigate, 'tab', { workspaceMode: 'sessions', ownerRoute: localOwner })
    }
    expect(ids(app)).toEqual([])
    expect(navigate).not.toHaveBeenCalled()
    expect(takeSessionDraft('draft').text).toBe('unproven draft')
    expect(takeSessionDraft('attachments').attachments).toEqual([attachment])
    expect(getQueuedPrompts('queue')).toMatchObject([{ text: 'unproven queued prompt' }])
    expect(app.states.$sessionStates.get()['old-runtime']?.owner).toEqual(maxOwner)
  })

  it('uses live Portal search only during that search and never claims a same-id twin in Recents', async () => {
    const pending = ['twin', 'max-only', 'stale', 'alias', 'partial', 'unlisted']
    window.localStorage.setItem(legacyKey, JSON.stringify({
      default: pending.map(storedSessionId => ({ storedSessionId, dir: 'left' }))
    }))
    const app = await boot(local)
    app.session.setSessions([{ id: 'twin', connection_id: 'local', profile: 'default' } as never])
    const api = await import('@/api/client')
    const { $fleetRoster } = await import('./fleet-roster')
    const { act, renderHook, waitFor } = await import('@testing-library/react/pure')
    // The Sessions search consumes the Bot title and agent metadata, not the
    // Bot SDK's UI graph. Keep that graph out of this cold boot after resetModules.
    // Owner selection, search coverage, and all tile actions below stay real.
    vi.doMock('@/plugins/hermes-bots/canonical-chat', () => ({ CANONICAL_CHAT_TITLE: 'Bot Chat' }))
    vi.doMock('@/plugins/hermes-bots/data', async () => ({ $botMeta: (await import('nanostores')).atom({}) }))
    let searchModule: typeof PortalSearch
    try {
      searchModule = await import('@/app/chat/sidebar/use-simplified-session-search')
    } finally {
      vi.doUnmock('@/plugins/hermes-bots/canonical-chat')
      vi.doUnmock('@/plugins/hermes-bots/data')
    }
    const { useSimplifiedSessionSearch } = searchModule
    const { openSession } = await import('@/app/open-session')
    const { canOpenSessionOwner } = await import('./session-owner-open')
    api.$apiRequestScope.set({ connectionId: 'local', profile: 'default' })
    app.profile.$profiles.set([])
    const roster = { primaryConnectionId: 'local', sources: [], agents: [
      { connectionId: 'local', connectionKind: 'local', connectionLabel: 'Air', handle: 'air', profile: 'default' },
      { connectionId: 'max', connectionKind: 'remote', connectionLabel: 'Max', handle: 'max', profile: 'default' }
    ] } satisfies NonNullable<typeof $fleetRoster.value>
    $fleetRoster.set(roster)
    const search = vi.spyOn(api, 'hermesApi').mockImplementation(async request => {
      const probe = request.path.match(/^\/api\/sessions\/([^/]+)\/mutation-snapshot/)
      if (probe) {return { session_id: probe[1], exists: request.connectionId === 'max' || probe[1] === 'twin' }}
      if (request.path.includes('q=refined')) {return { results: request.connectionId === 'max' ? [] : [
        { session_id: 'twin', profile: 'default', snippet: 'refined' }
      ] }}
      if (request.connectionId !== 'max') {
        if (request.path.includes('q=partial')) {throw new Error('Air offline')}
        return { results: [] }
      }
      const keys = request.path.includes('q=partial') ? ['partial'] : request.path.includes('q=solo')
        ? ['unlisted'] : ['twin', 'max-only', 'stale', 'alias-tip']
      return { results: keys.map(session_id => ({ session_id, profile: 'default', snippet: 'match',
        lineage_root: session_id === 'alias-tip' ? 'alias' : null })) }
    })
    const hook = renderHook((q: string) => useSimplifiedSessionSearch(q), { initialProps: 'match' })
    const navigate = vi.fn()
    const open = (id: string, ownerRoute = maxOwner) => openSession(id, navigate, 'tab', { workspaceMode: 'sessions', ownerRoute })
    try {
      // During debounce a matching recent row is not proof that there is no twin.
      expect(canOpenSessionOwner('twin', localOwner, 'preview')).toBe(false)
      await waitFor(() => expect(hook.result.current.rows).toHaveLength(4))
      expect(hook.result.current.rows.every(row => row.connection_id === 'max')).toBe(true)
      expect.soft(canOpenSessionOwner('twin', localOwner, 'preview')).toBe(false)
      await open('twin', localOwner)
      await open('twin')
      await open('alias')
      await open('alias-tip')
      expect.soft(ids(app)).toEqual([])
      expect.soft(canOpenSessionOwner('max-only', maxOwner, 'preview')).toBe(true)
      await open('max-only')
      expect.soft(app.states.sessionTileOwnerRoute('max-only')).toEqual(maxOwner)
      expect(app.session.$sessions.get().map(row => row.id)).toEqual(['twin'])
      hook.rerender('refined')
      await waitFor(() => expect(hook.result.current.rows.map(row => row.connection_id)).toEqual(['local']))
      expect(hook.result.current.failed).toBe(false)
      await open('twin', localOwner)
      expect.soft(ids(app)).toEqual(['max-only'])
      expect.soft(JSON.parse(window.localStorage.getItem(portalKey)!).blockedIds).toContain('twin')
      expect.soft(search.mock.calls.filter(([r]) => r.path.includes('/twin/mutation-snapshot'))
        .map(([r]) => r.connectionId).sort()).toEqual(['local', 'max'])
      hook.rerender('partial')
      await waitFor(() => expect(hook.result.current.partial).toBe(true))
      expect(hook.result.current.failed).toBe(false)
      expect(hook.result.current.rows.map(row => row.id)).toEqual(['partial'])
      await open('partial')
      await open('stale')
      expect.soft(ids(app)).toEqual(['max-only'])
      // All issued requests succeed, but one of the registered machines was never queried.
      act(() => $fleetRoster.set({ ...roster, agents: roster.agents.slice(1) }))
      hook.rerender('solo')
      await waitFor(() => expect(hook.result.current.rows.map(row => row.id)).toEqual(['unlisted']))
      expect(hook.result.current.failed).toBe(false)
      await open('unlisted')
      expect.soft(ids(app)).toEqual(['max-only'])
    } finally {
      hook.unmount()
      search.mockRestore()
    }
    await open('stale')
    await open('unlisted')
    expect.soft(ids(app)).toEqual(['max-only'])
    expect(navigate).not.toHaveBeenCalled()
  })

  it('GA2 refuses an unseen twin, inconclusive replies and stale opens without a preceding search', async () => {
    const cases = ['hidden-twin', 'offline', 'bad-id', 'malformed', 'deleted', 'late', 'new-draft', 'new-query']
    window.localStorage.setItem(legacyKey, JSON.stringify({
      default: cases.map(storedSessionId => ({ storedSessionId, dir: 'left' }))
    }))
    const app = await boot(local)
    app.session.setSessions(cases.map(id => ({ id, connection_id: 'local', profile: 'default' })) as never)
    const { openSession } = await import('@/app/open-session')
    const { noteUserSessionOpen } = await import('./session-open-intent')
    const { stashSessionDraft, takeSessionDraft } = await import('./composer')
    const navigate = vi.fn()
    const probe = vi.spyOn(await import('@/api/client'), 'hermesApi').mockImplementation(async request => {
      const id = request.path.split('/')[3]
      if (request.connectionId === 'local') {return { session_id: id, exists: id !== 'deleted' }}
      if (id === 'offline') {throw new Error('Max offline')}
      if (id === 'malformed') {return { session_id: id }}
      return { session_id: id === 'bad-id' ? 'other' : id, exists: id === 'hidden-twin' }
    })
    try {
      for (const id of cases) {
        const done = openSession(id, navigate, 'tab', { workspaceMode: 'sessions', ownerRoute: localOwner })
        if (id === 'late') {noteUserSessionOpen()}
        if (id === 'new-draft') {stashSessionDraft(id, 'keep', [])}
        if (id === 'new-query') {app.session.beginPortalSearch().dispose()}
        await done
        expect.soft(ids(app), id).toEqual([])
        expect.soft(JSON.parse(window.localStorage.getItem(portalKey)!).blockedIds, id).toContain(id)
      }
      expect(probe.mock.calls.filter(([r]) => r.connectionId === 'max').map(([r]) => r.path.split('/')[3])).toEqual(cases)
      expect(takeSessionDraft('new-draft').text).toBe('keep')
      expect(navigate).not.toHaveBeenCalled()
    } finally {
      probe.mockRestore()
    }
  })

  it('GA2 keeps a pre-GA2 undifferentiated blocked id closed', async () => {
    const id = 'old-block'
    window.localStorage.setItem(legacyKey, JSON.stringify({ default: [{ storedSessionId: id, dir: 'left' }] }))
    window.localStorage.setItem(portalKey, JSON.stringify({ tiles: [], blockedIds: [id] }))
    const app = await boot(local)
    app.session.setSessions([{ id, connection_id: 'local', profile: 'default' } as never])
    const { openSession } = await import('@/app/open-session')
    openSession(id, vi.fn(), 'tab', { workspaceMode: 'sessions', ownerRoute: localOwner })
    expect(ids(app)).toEqual([])
  })

  it('GA2 does not claim a sidebar snapshot on an explicit click', async () => {
    const id = 'cached-air'
    window.localStorage.setItem(legacyKey, JSON.stringify({ default: [{ storedSessionId: id, dir: 'left' }] }))
    const app = await boot(local)
    const snapshot = await import('./sidebar-snapshot')
    const scope = snapshot.currentSidebarSnapshotScope()
    expect(scope).toBeTruthy()
    snapshot.saveSidebarSnapshot(scope!, [{ id, connection_id: 'local', profile: 'default' } as never])
    expect(snapshot.hydrateSidebarSnapshot(scope!)).toBe(1)
    const { openSession } = await import('@/app/open-session')
    openSession(id, vi.fn(), 'tab', { workspaceMode: 'sessions', ownerRoute: localOwner })
    expect(ids(app)).toEqual([])
    expect(app.states.sessionOwnerOpenable(id, localOwner)).toBe(false)
  })

  it('does not fall back to v2 when a migrated two-owner Portal temporarily has only Air', async () => {
    const raw = JSON.stringify({ default: [tile('closed-air', localOwner), tile('keep-max', maxOwner), tile('keep-air', localOwner)] })
    window.localStorage.setItem(legacyKey, raw)
    const first = await boot(local)
    expect(ids(first)).toEqual(['closed-air', 'keep-max', 'keep-air'])
    first.states.closeSessionTile('closed-air')
    first.states.openSessionTile('new-air', 'center', 'workspace', null, { ownerRoute: localOwner, workspaceMode: 'sessions' })

    first.registryState.$connectionsRegistry.set(airOnly)
    expect.soft(ids(first)).toEqual(['keep-air', 'new-air'])
    first.states.openSessionTile('only-air-now', 'right', 'workspace', null, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    expect.soft(first.states.sessionOwnerOpenable('keep-max', localOwner)).toBe(false)
    const after = await boot(local, airOnly)
    expect.soft(ids(after)).toEqual(['keep-air', 'new-air', 'only-air-now'])
    after.registryState.$connectionsRegistry.set(registry)
    expect.soft(ids(after)).toEqual(['keep-max', 'keep-air', 'new-air', 'only-air-now'])
    expect.soft(ids(await boot(local))).toEqual(['keep-max', 'keep-air', 'new-air', 'only-air-now'])
    expect(window.localStorage.getItem(legacyKey)).toBe(raw)
  })

  it('keeps a never-migrated single source on the v2 reader and writer', async () => {
    window.localStorage.setItem(legacyKey, JSON.stringify({ default: [{ storedSessionId: 'legacy-air', dir: 'left' }] }))
    const first = await boot(local, airOnly)
    expect(ids(first)).toEqual(['legacy-air'])
    expect(first.states.sessionTileOwnerRoute('legacy-air')).toBeUndefined()
    first.states.openSessionTile('new-air', 'center', 'workspace', null, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    expect(ids(await boot(local, airOnly))).toEqual(['legacy-air', 'new-air'])
    expect(window.localStorage.getItem(portalKey)).toBeNull()
  })

  it('does not mount both owners of an id the pane registry cannot distinguish', async () => {
    window.localStorage.setItem(legacyKey, JSON.stringify({
      default: [tile('shared', maxOwner)],
      'conn:max::default': [tile('shared', localOwner), tile('safe', maxOwner)]
    }))
    const app = await boot(max)
    expect(ids(app)).toEqual(['safe'])
    expect(app.states.sessionOwnerOpenable('shared', maxOwner)).toBe(false)
    app.states.openSessionTile('shared', 'center', 'workspace', undefined, { ownerRoute: maxOwner, workspaceMode: 'sessions' })
    expect(ids(app)).toEqual(['safe'])
  })

  it('does not focus a different owner through an id that is only an alias on the requested owner', async () => {
    const app = await installPanes(await boot(max))
    app.states.openSessionTile('shared-root', 'center', 'workspace', undefined, { ownerRoute: maxOwner, workspaceMode: 'sessions' })
    app.session.setSessions([{ connection_id: 'local', profile: 'default', id: 'air-tip', _lineage_root_id: 'shared-root' } as never])
    expect(app.states.focusOpenSession('air-tip', { ownerRoute: localOwner, workspaceMode: 'sessions' })).toBeNull()
    expect(app.$focusedStoredSessionId.get()).toBeNull()
  })

  it('reprojects the strip when the last registered owner appears without losing the saved order', async () => {
    const third: DesktopConnectionsRegistry = {
      ...registry,
      connections: [...registry.connections, { id: 'third', kind: 'remote', label: 'Third', tokenPreview: null, tokenSet: false }]
    }
    const first = await boot(max, third)
    for (const [id, owner] of [['air', localOwner], ['third', { connectionId: 'third', profile: 'default' }], ['max', maxOwner]] as const) {
      first.states.openSessionTile(id, 'center', 'workspace', undefined, { ownerRoute: owner, workspaceMode: 'sessions' })
    }
    const pending = await boot(max)
    expect(ids(pending)).toEqual(['air', 'max'])
    pending.states.closeSessionTile('air')
    pending.registryState.$connectionsRegistry.set(third)
    expect(ids(pending)).toEqual(['third', 'max'])
    expect(ids(await boot(max, third))).toEqual(['third', 'max'])
  })

  it('keeps Classic connection buckets separate even with a populated registry', async () => {
    window.history.replaceState(null, '', '/?shell=classic')
    const app = await boot(max)
    app.states.openSessionTile('max-only', 'center', 'workspace', null, { ownerRoute: maxOwner, workspaceMode: 'sessions' })
    app.session.setConnection(local)
    expect(ids(app)).toEqual([])
    app.session.setConnection(max)
    expect(ids(app)).toEqual(['max-only'])
    expect(window.localStorage.getItem(portalKey)).toBeNull()
  })

  it('keeps an explicitly bound window out of the main Portal strip', async () => {
    const main = await boot(max)
    main.states.openSessionTile('main-only', 'center', 'workspace', undefined, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    const stored = window.localStorage.getItem(portalKey)
    window.history.replaceState(null, '', '/?shell=redesign&peer=1&profileWindow=1&connectionId=max&profile=default')
    const exclusive = await boot(max)
    expect(ids(exclusive)).toEqual([])
    exclusive.states.openSessionTile('exclusive-only', 'center', 'workspace', undefined, { ownerRoute: maxOwner, workspaceMode: 'sessions' })
    expect(ids(exclusive)).toEqual(['exclusive-only'])
    expect(window.localStorage.getItem(portalKey)).toBe(stored)
  })

  it('does not restore tabs for a profile explicitly deleted from this connection', async () => {
    const first = await boot(max)
    first.states.openSessionTile('air', 'center', 'workspace', undefined, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    first.states.openSessionTile('max', 'center', 'workspace', undefined, { ownerRoute: maxOwner, workspaceMode: 'sessions' })
    first.states.dropTilesForProfile('default', localOwner)
    expect(ids(first)).toEqual(['max'])
    expect(ids(await boot(max))).toEqual(['max'])
  })

  it('keeps the exact split and focused group when the displayed tile rotates', async () => {
    const app = await installPanes(await boot(max))
    app.states.openSessionTile('old', 'right', 'workspace', undefined, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    app.states.openSessionTile('other', 'center', 'session-tile:old', null, { ownerRoute: maxOwner, workspaceMode: 'sessions' })
    expect(app.states.focusOpenSession('old', { ownerRoute: localOwner, workspaceMode: 'sessions' })).toBe('tile')
    const previousGroup = app.findGroupOfPane(app.$layoutTree.get()!, 'session-tile:old')
    expect(previousGroup?.panes).toEqual(['session-tile:old', 'session-tile:other'])
    app.states.recordSessionEventScope({ ...localOwner, session_id: 'air-runtime' })
    app.states.rekeySessionTile('old', 'new', 'air-runtime')
    expect(app.findGroupOfPane(app.$layoutTree.get()!, 'session-tile:new')).toMatchObject({
      id: previousGroup!.id, active: 'session-tile:new', panes: ['session-tile:new', 'session-tile:other']
    })
    expect(app.$focusedStoredSessionId.get()).toBe('new')
  })

  it('rotates the runtime owner in the live strip and all persisted scopes, leaving a same-ID twin untouched', async () => {
    window.localStorage.setItem(legacyKey, JSON.stringify({
      default: [tile('before', localOwner, { anchor: 'workspace', before: null, dir: 'left' })],
      'conn:max::default': [tile('before', localOwner), tile('max-second', maxOwner)],
      'conn:max::inactive': [tile('before', maxOwner), tile('before', localOwner, { dir: 'right' })]
    }))
    const app = await boot(local)
    app.states.patchSessionTile('before', { runtimeId: 'runtime-air' })
    app.states.recordSessionEventScope({ ...localOwner, session_id: 'runtime-air' })
    app.states.rekeySessionTile('before', 'after', 'runtime-air')
    expect(app.states.$sessionTiles.get()[0]).toMatchObject({
      anchor: 'workspace', before: null, dir: 'left', ownerRoute: localOwner, runtimeId: 'runtime-air', storedSessionId: 'after'
    })
    const saved = JSON.parse(window.localStorage.getItem(legacyKey)!)
    expect(saved.default.map((item: { storedSessionId: string }) => item.storedSessionId)).toEqual(['after'])
    expect(saved['conn:max::default'].map((item: { storedSessionId: string }) => item.storedSessionId)).toEqual(['after', 'max-second'])
    expect(saved['conn:max::inactive']).toEqual([tile('before', maxOwner), tile('after', localOwner, { dir: 'right' })])
  })

  it('does not persist a rotated tile under the colliding id of another owner’s main chat', async () => {
    const app = await boot(max)
    app.states.openSessionTile('air-old', 'right', 'workspace', undefined, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    app.session.setSessionOwnerHint('max-main', maxOwner)
    app.session.$selectedStoredSessionId.set('max-main')
    app.states.recordSessionEventScope({ ...localOwner, session_id: 'air-runtime' })
    app.states.rekeySessionTile('air-old', 'max-main', 'air-runtime')
    expect(ids(app)).toEqual(['air-old'])
    expect(ids(await boot(max))).toEqual(['air-old'])
  })

  it('restores the focused tile in a split without making it the selected main chat', async () => {
    const first = await installPanes(await boot(max))
    first.session.$selectedStoredSessionId.set('main-max')
    first.states.openSessionTile('air-side', 'right', 'workspace', undefined, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    expect(first.states.focusOpenSession('air-side', { ownerRoute: localOwner, workspaceMode: 'sessions' })).toBe('tile')
    expect(first.$focusedStoredSessionId.get()).toBe('air-side')

    const reload = await installPanes(await boot(max))
    reload.states.markSelectionRestore()
    reload.session.$selectedStoredSessionId.set('main-max')
    await Promise.resolve()
    expect(reload.$focusedStoredSessionId.get()).toBe('air-side')
    expect(reload.session.$selectedStoredSessionId.get()).toBe('main-max')
  })

  it('does not replay an old focused tile over a manual main selection during discovery', async () => {
    const first = await installPanes(await boot(max))
    first.states.openSessionTile('air-side', 'right', 'workspace', undefined, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    expect(first.states.focusOpenSession('air-side', { ownerRoute: localOwner, workspaceMode: 'sessions' })).toBe('tile')

    const pending = await installPanes(await boot(max, null))
    window.dispatchEvent(new MouseEvent('pointerdown'))
    pending.session.$selectedStoredSessionId.set('manual-max')
    pending.registryState.$connectionsRegistry.set(registry)
    await Promise.resolve()
    expect(ids(pending)).toEqual(['air-side'])
    expect(pending.$focusedStoredSessionId.get()).toBe('manual-max')

    const later = await installPanes(await boot(max))
    later.states.markSelectionRestore()
    later.session.$selectedStoredSessionId.set('manual-max')
    await Promise.resolve()
    expect(later.$focusedStoredSessionId.get()).toBe('manual-max')
  })

  it('keeps a newly opened and focused tile when discovery catches up', async () => {
    const first = await boot(max)
    first.states.openSessionTile('saved-air', 'center', 'workspace', undefined, { ownerRoute: localOwner, workspaceMode: 'sessions' })
    const saved = window.localStorage.getItem(portalKey)

    const pending = await installPanes(await boot(max, null))
    window.dispatchEvent(new MouseEvent('pointerdown'))
    const scope = { ownerRoute: maxOwner, workspaceMode: 'sessions' as const }
    pending.states.openSessionTile('manual-tile', 'right', 'workspace', undefined, scope)
    expect(pending.states.focusOpenSession('manual-tile', scope)).toBe('tile')
    expect(window.localStorage.getItem(portalKey)).toBe(saved)
    pending.registryState.$connectionsRegistry.set(registry)
    expect(ids(pending)).toEqual(['saved-air', 'manual-tile'])
    expect(pending.$focusedStoredSessionId.get()).toBe('manual-tile')
    const reloaded = await installPanes(await boot(max))
    await Promise.resolve()
    expect(reloaded.$focusedStoredSessionId.get()).toBe('manual-tile')
  })
})