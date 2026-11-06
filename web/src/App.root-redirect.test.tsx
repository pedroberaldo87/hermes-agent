// @vitest-environment jsdom
// Opening the dashboard root without ?profile= (the bare tailnet or localhost
// address) must land on Sessions with the scope in the URL, not on an empty
// page at /?profile=X. Entered through the real App and ProfileProvider; only
// the network, the Sessions page body and sidebar widgets the redirect never
// reads are stubbed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router'

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  const pending = () => new Promise<never>(() => {})
  return { ...actual, api: new Proxy({}, { get: () => pending }), setManagementProfile: () => {} }
})

vi.mock('@/pages/SessionsPage', async () => {
  const { createElement } = await import('react')
  return { default: () => createElement('p', { 'data-page': 'sessions' }, 'sessions') }
})

vi.mock('@nous-research/ui/ui/components/selection-switcher', () => ({ SelectionSwitcher: () => null }))
vi.mock('@/components/ProfileSwitcher', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ProfileSwitcher: () => null
}))
vi.mock('@/components/AuthWidget', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  AuthWidget: () => null
}))
vi.mock('@/components/SidebarFooter', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  SidebarFooter: () => null
}))
vi.mock('@/components/ShellNotices', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ShellNotices: () => null
}))
vi.mock('@/components/CockpitSidebarSlot', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  CockpitSidebarSlot: () => null
}))
vi.mock('@/components/LanguageSwitcher', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  LanguageSwitcher: () => null
}))
vi.mock('@/components/ThemeSwitcher', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ThemeSwitcher: () => null
}))

import App from '@/App'
import { ProfileProvider } from '@/contexts/ProfileProvider'
import { SystemActionsProvider } from '@/contexts/SystemActions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

function UrlProbe() {
  const { pathname, search } = useLocation()
  return <output data-probe="url" data-url={pathname + search} />
}

async function openDashboard(entry: string) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <SystemActionsProvider>
          <ProfileProvider>
            <App />
            <UrlProbe />
          </ProfileProvider>
        </SystemActionsProvider>
      </MemoryRouter>
    )
  )
  // The redirect target is a lazy route: let it load and render.
  for (let i = 0; i < 20; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
}

beforeEach(() => {
  window.__HERMES_INITIAL_PROFILE__ = 'default'
  vi.stubGlobal('fetch', () => new Promise(() => {}))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false
    })
  })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  delete window.__HERMES_INITIAL_PROFILE__
  vi.unstubAllGlobals()
})

describe('dashboard root', () => {
  it('opened without ?profile= lands on Sessions with the scope in the URL', async () => {
    await openDashboard('/')

    expect(container.querySelector<HTMLElement>('[data-probe="url"]')?.dataset.url).toBe('/sessions?profile=default')
    expect(container.querySelector('[data-page="sessions"]')).not.toBeNull()
  })
})
