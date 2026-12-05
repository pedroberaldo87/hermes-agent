import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import type * as Hermes from '@/hermes'
import { queryClient } from '@/lib/query-client'
import { $activeGatewayProfile, $profiles } from '@/store/profile'
import { $connection } from '@/store/session'
import type { ProfileInfo } from '@/types/hermes'

import { agentModelCatalogKey, preloadAgentModelCatalogs } from './agent-model-catalog'
import { FIRST_LOAD_BUDGET_MS } from './agent-model-picker'
import { AgentModelPill } from './agent-model-pill'

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
})

const api = vi.hoisted(() => ({
  getGlobalModelInfo: vi.fn(),
  getGlobalModelOptions: vi.fn(),
  getHermesConfigRecord: vi.fn()
}))

// Only the transport is faked: the catalog queue, the config cache and the picker run for real.
vi.mock('@/hermes', async importOriginal => ({ ...(await importOriginal<typeof Hermes>()), ...api }))

const OWNER = { connectionId: 'local', profile: 'research' }
const PILL = "Gemini 3.1 Pro, Research's default model"

const CATALOG = {
  providers: [
    {
      authenticated: true,
      capabilities: { 'gemini-3.1-pro': { reasoning: true } },
      models: ['gemini-3.1-pro'],
      name: 'Google',
      slug: 'google'
    }
  ]
}

const CONFIG = { agent: { reasoning_effort: 'medium' } }

/** Replies a case holds open; every one is answered before the case ends so no queue slot leaks. */
const held: Array<() => void> = []

function hold<T>(value: T) {
  const reply = Promise.withResolvers<T>()
  held.push(() => reply.resolve(value))

  return { promise: reply.promise, release: () => reply.resolve(value) }
}

beforeEach(() => {
  $activeGatewayProfile.set('default')
  $connection.set({ mode: 'local' } as NonNullable<ReturnType<typeof $connection.get>>)
  $profiles.set([{ model: 'gemini-3.1-pro', name: 'research', provider: 'google' } as ProfileInfo])
  api.getGlobalModelInfo.mockResolvedValue({ model: 'gemini-3.1-pro', provider: 'google' })
  api.getGlobalModelOptions.mockResolvedValue(CATALOG)
  api.getHermesConfigRecord.mockResolvedValue(CONFIG)
})

afterEach(async () => {
  held.splice(0).forEach(release => release())
  await act(async () => {})
  cleanup()
  vi.useRealTimers()
  Object.values(api).forEach(fn => fn.mockReset())
  queryClient.clear()
})

function renderPill() {
  render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <AgentModelPill
          connectionId="local"
          label="Research"
          profile="research"
          saved={{ model: 'gemini-3.1-pro', provider: 'google' }}
        />
      </QueryClientProvider>
    </MemoryRouter>
  )
}

async function openPopover() {
  fireEvent.click(screen.getByRole('button', { name: PILL }))

  return screen.findByRole('dialog', { name: PILL })
}

const skeleton = (dialog: HTMLElement) => dialog.querySelector('[data-slot="model-settings-skeleton"]')

it('does not open by halves: Provider and Model wait for the reasoning row', async () => {
  const config = hold(CONFIG)
  api.getHermesConfigRecord.mockReturnValue(config.promise)
  renderPill()
  const dialog = await openPopover()

  // The catalog has answered, the config has not: still one skeleton, no Provider on its own.
  await vi.waitFor(() => expect(queryClient.getQueryData(agentModelCatalogKey(OWNER))).toBeTruthy())
  expect(skeleton(dialog)).not.toBeNull()
  expect(within(dialog).queryByRole('combobox', { name: 'Provider' })).toBeNull()

  await act(async () => config.release())
  await within(dialog).findByRole('combobox', { name: 'Provider' })
  // Same paint: the reasoning row is already there.
  expect(within(dialog).getByRole('combobox', { name: 'Reasoning' })).toBeTruthy()
  expect(skeleton(dialog)).toBeNull()
})

it('opens whole at once when the Agents page preloaded the agent', async () => {
  await preloadAgentModelCatalogs([OWNER])
  expect(api.getGlobalModelOptions).toHaveBeenCalledWith(undefined, OWNER)
  expect(api.getHermesConfigRecord).toHaveBeenCalledWith(OWNER)
  renderPill()
  const dialog = await openPopover()

  // First paint of the popover: no skeleton, Provider and Reasoning together.
  expect(skeleton(dialog)).toBeNull()
  expect(within(dialog).getByRole('combobox', { name: 'Provider' })).toBeTruthy()
  expect(within(dialog).getByRole('combobox', { name: 'Reasoning' })).toBeTruthy()
})

it('a first load past the budget offers a retry instead of an endless skeleton, and a late answer still opens', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const catalog = hold(CATALOG)
  api.getGlobalModelOptions.mockReturnValue(catalog.promise)
  renderPill()
  const dialog = await openPopover()

  expect(skeleton(dialog)).not.toBeNull()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(FIRST_LOAD_BUDGET_MS - 1_000)
  })
  expect(within(dialog).queryByRole('alert')).toBeNull()

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000)
  })
  expect(within(dialog).getByRole('alert').textContent).toBe('Could not load models')
  expect(within(dialog).getByRole('button', { name: 'Retry' })).toBeTruthy()

  await act(async () => catalog.release())
  await within(dialog).findByRole('combobox', { name: 'Provider' })
  expect(within(dialog).getByRole('combobox', { name: 'Reasoning' })).toBeTruthy()
})
