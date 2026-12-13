// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

// What an earlier local build saved must survive the upgrade to the window's own stores, and a
// restored tab keeps its chat's name while the owning machine has not answered.

const TILES_KEY = 'hermes.desktop.sessionTiles.v2'
const PORTAL_TILES_KEY = 'hermes.desktop.portalSessionTiles.v1'
const PIN_ORDER_KEY = 'hermes.desktop.portalSidebar.pinOrder.v1'
const AIR = { connectionId: 'local', profile: 'default' }
const MAX = { connectionId: 'max', profile: 'default' }

const read = (key: string) => JSON.parse(localStorage.getItem(key) ?? 'null')

beforeEach(() => {
  localStorage.clear()
  vi.resetModules()
})

describe('upgrade from the Portal tab store', () => {
  it('replaces the stale per-backend buckets with the Portal strip, keeping Bot tabs', async () => {
    localStorage.setItem(
      TILES_KEY,
      JSON.stringify({
        default: [
          { storedSessionId: 'stale', ownerRoute: AIR },
          { storedSessionId: 'bot', workspaceMode: 'bots', workspaceOwnerKey: 'local::emp' }
        ]
      })
    )
    localStorage.setItem(
      PORTAL_TILES_KEY,
      JSON.stringify({ tiles: [{ storedSessionId: 'air', ownerRoute: AIR }, { storedSessionId: 'max', ownerRoute: MAX }] })
    )
    const { adoptPortalTiles, loadTilesByProfile } = await import('./session-states/saved-tiles')

    adoptPortalTiles()

    const restored = Object.values(loadTilesByProfile()).flat()
    expect(restored.map(tile => tile.storedSessionId).sort()).toEqual(['air', 'bot', 'max'])
    expect(restored.find(tile => tile.storedSessionId === 'max')?.ownerRoute).toEqual(MAX)
    expect(localStorage.getItem(PORTAL_TILES_KEY)).toBeNull()
  })

  it('leaves the buckets alone when there is no Portal strip', async () => {
    const buckets = JSON.stringify({ default: [{ storedSessionId: 'kept' }] })
    localStorage.setItem(TILES_KEY, buckets)
    const { adoptPortalTiles } = await import('./session-states/saved-tiles')

    adoptPortalTiles()

    expect(localStorage.getItem(TILES_KEY)).toBe(buckets)
  })

  it('carries the saved order of the pinned chats over, once', async () => {
    localStorage.setItem(
      PIN_ORDER_KEY,
      JSON.stringify([JSON.stringify(['max', 'default', 'b']), 'junk', JSON.stringify(['local', 'default', 'a'])])
    )
    const { $pinnedOrder, inPinnedOrder } = await import('./pinned-order')

    expect(inPinnedOrder([{ id: 'a' }, { id: 'b' }], $pinnedOrder.get()).map(row => row.id)).toEqual(['b', 'a'])
    expect(read(PIN_ORDER_KEY)).toBeNull()
  })
})

describe('remembered tab name', () => {
  it('names a chat per machine after a reload, and forgets a chat that lost its name', async () => {
    const first = await import('./session-tab-title-cache')
    first.rememberTabTitle(MAX, 'chat', 'Deploy')

    vi.resetModules()
    const reloaded = await import('./session-tab-title-cache')
    expect(reloaded.rememberedTabTitle(MAX, 'chat')).toBe('Deploy')
    expect(reloaded.rememberedTabTitle(AIR, 'chat')).toBeUndefined()

    reloaded.rememberTabTitle(MAX, 'chat', undefined)
    expect(reloaded.rememberedTabTitle(MAX, 'chat')).toBeUndefined()
  })
})
