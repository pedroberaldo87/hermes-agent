// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The window is set to one machine (`max`) while the first tab holds a chat that lives on another
// (`local`, the device the Desktop runs on). Opening a page (Kanban) swaps the workspace pane's
// content but keeps that chat selected underneath. Plugin pages must then follow the machine the
// window is set to: the Kanban cache is keyed by the window's connection, so reading the other
// machine's board made it flip between the two boards.
describe('plugins follow the window machine, not a chat from another machine', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.resetModules()
  })

  afterEach(() => {
    Reflect.deleteProperty(window, 'hermesDesktop')
    vi.resetModules()
  })

  async function setup() {
    const getConnectionFor = vi.fn(async () => ({ baseUrl: 'http://127.0.0.1:1', mode: 'remote', token: 't' }))

    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { getConnection: vi.fn(async () => ({ baseUrl: 'http://127.0.0.1:1', token: 't' })), getConnectionFor }
    })

    const { host } = await import('@/sdk/index')
    const plugins = await import('@/api/plugins')
    const routes = await import('@/app/routes')
    const profile = await import('@/store/profile')
    const session = await import('@/store/session')

    session.setConnection({ connectionId: 'max', mode: 'remote' } as never)
    profile.$activeGatewayProfile.set('default')
    session.$sessions.set([{ connection_id: 'local', id: 'air-chat', profile: 'default' } as never])
    session.$selectedStoredSessionId.set('air-chat')

    return { getConnectionFor, host, plugins, routes, session }
  }

  it('a page in front reads the window machine, not the chat the first tab holds', async () => {
    const { getConnectionFor, host, plugins, routes, session } = await setup()

    routes.$workspaceIsPage.set(true)

    expect(host.state.focusedSessionOwner.get()).toEqual({ connectionId: 'max', profile: 'default' })
    await plugins.activeConnection()
    expect(getConnectionFor).toHaveBeenLastCalledWith({ connectionId: 'max', profile: 'default' })

    routes.$workspaceIsPage.set(false)
    session.$sessions.set([])
    session.$selectedStoredSessionId.set(null)
    session.setConnection(null)
  })

  it('a chat from another machine in front keeps its owner, while plugin calls stay on the window machine', async () => {
    const { getConnectionFor, host, plugins, routes, session } = await setup()

    routes.$workspaceIsPage.set(false)

    expect(host.state.focusedSessionOwner.get()).toEqual({ connectionId: 'local', profile: 'default' })
    await plugins.activeConnection()
    expect(getConnectionFor).toHaveBeenLastCalledWith({ connectionId: 'max', profile: 'default' })

    session.$sessions.set([])
    session.$selectedStoredSessionId.set(null)
    session.setConnection(null)
  })
})
