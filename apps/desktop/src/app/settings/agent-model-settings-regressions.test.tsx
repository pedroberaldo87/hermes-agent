// @vitest-environment jsdom
import type { ModelOptionProvider, ModelOptionsResult } from '@hermes/shared'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'

import type * as Hermes from '@/hermes'
import { queryClient } from '@/lib/query-client'

import { AgentModelPicker } from '../agent-settings/agent-model-picker'

import { ModelSettings } from './model-settings'
import { SettingsOwnerContext } from './profile-scope'

const api = vi.hoisted(() => ({
  getAuxiliaryModels: vi.fn(),
  getGlobalModelInfo: vi.fn(),
  getGlobalModelOptions: vi.fn(),
  getHermesConfigRecord: vi.fn(),
  getMoaModels: vi.fn(),
  getRecommendedDefaultModel: vi.fn(),
  setEnvVar: vi.fn(),
  setModelAssignment: vi.fn()
}))
vi.mock('@/hermes', async original => ({ ...(await original<typeof Hermes>()), ...api }))

const owner = { connectionId: 'test-remote', profile: 'analyst' }
const opus = { provider: 'anthropic', model: 'opus' }
const anthropic = { slug: opus.provider, name: 'Anthropic', authenticated: true, models: [opus.model] }
const hosted = {
  slug: 'custom:lab',
  name: 'Lab endpoint',
  authenticated: true,
  is_user_defined: true,
  api_url: 'http://127.0.0.1:9800/v1',
  models: []
}
const onApply = vi.fn()

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
})

afterEach(() => {
  cleanup()
  queryClient.clear()
  Object.values(api).forEach(mock => mock.mockReset())
  onApply.mockReset()
})

async function mount(surface: 'card' | 'settings') {
  api.getAuxiliaryModels.mockResolvedValue({ main: opus, tasks: [] })
  api.getGlobalModelInfo.mockResolvedValue(opus)
  api.getHermesConfigRecord.mockResolvedValue({})
  api.getMoaModels.mockResolvedValue(null)
  render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <SettingsOwnerContext.Provider value={owner}>
          {surface === 'card' ? (
            <AgentModelPicker onApply={onApply} onOpenSettings={() => {}} owner={owner} pending={false} saved={opus} />
          ) : (
            <ModelSettings agentLayout subpage="main" />
          )}
        </SettingsOwnerContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>
  )
  if (surface === 'settings') {
    fireEvent.click(await screen.findByRole('button', { name: 'Model' }))
  }
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Model' }).textContent).toBe('opus'))
}

async function chooseProvider(name: string) {
  const trigger = await screen.findByRole('combobox', { name: 'Provider' })
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole('option', { name }))
  await waitFor(() => expect(trigger.ownerDocument.activeElement).toBe(trigger))
}

function list(...providers: ModelOptionProvider[]): ModelOptionsResult {
  return { providers }
}

it.each(['card', 'settings'] as const)(
  'recovers the cold custom endpoint from %s only when the user explicitly refreshes',
  async surface => {
    let refreshes = 0
    api.getGlobalModelOptions.mockImplementation(async (options?: { refresh?: boolean }) => {
      if (!options?.refresh) {
        return list(anthropic, hosted)
      }

      if (++refreshes === 1) {
        throw new Error('offline')
      }

      return list({ ...anthropic, models: ['not-from-the-normal-catalog'] }, { ...hosted, models: ['lab-discovered'] })
    })
    await mount(surface)
    expect(api.getGlobalModelOptions).toHaveBeenCalledExactlyOnceWith(undefined, owner)
    await chooseProvider(hosted.name)
    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }))
    const search = await screen.findByRole('combobox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'lab' } })
    await waitFor(() => {
      expect(refreshes).toBe(0)
      expect(screen.getByText('No models found')).toBeTruthy()
    })
    expect(screen.getByRole('button', { name: 'Custom model…' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('option', { name: 'lab-discovered' })).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: 'lab-discovered' }))
    await chooseProvider(anthropic.name)
    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }))
    expect(await screen.findByRole('option', { name: 'opus' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'not-from-the-normal-catalog' })).toBeNull()
    expect(api.getGlobalModelOptions.mock.calls.filter(([options]) => options?.refresh)).toEqual([
      [{ refresh: true }, owner],
      [{ refresh: true }, owner]
    ])
    expect(onApply).not.toHaveBeenCalled()
    expect(api.setModelAssignment).not.toHaveBeenCalled()
  }
)

it.each(['same provider', 'another provider'] as const)(
  'keeps a user draft made during API-key activation (%s)',
  async target => {
    const gemini = {
      slug: 'gemini',
      name: 'Gemini',
      authenticated: false,
      auth_type: 'api_key',
      key_env: 'GEMINI_API_KEY',
      models: []
    }
    let authed = false
    const recommendation = Promise.withResolvers<{ model: string }>()
    api.getGlobalModelOptions.mockImplementation(async () =>
      list(
        { ...anthropic, models: [opus.model, 'opus-user-choice'] },
        authed ? { ...gemini, authenticated: true, models: ['gemini-user-choice', 'gemini-recommendation'] } : gemini
      )
    )
    api.setEnvVar.mockImplementation(async () => {
      authed = true
    })
    api.getRecommendedDefaultModel.mockReturnValue(recommendation.promise)
    await mount('settings')
    await chooseProvider('Gemini')
    fireEvent.change(await screen.findByPlaceholderText('Paste GEMINI_API_KEY'), { target: { value: 'test-key' } })
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    await waitFor(() => expect(api.getRecommendedDefaultModel).toHaveBeenCalledExactlyOnceWith('gemini', owner))
    if (target === 'another provider') {
      await chooseProvider('Anthropic')
    }
    const chosen = target === 'another provider' ? 'opus-user-choice' : 'gemini-user-choice'
    fireEvent.click(await screen.findByRole('combobox', { name: 'Model' }))
    fireEvent.click(await screen.findByRole('option', { name: chosen }))
    await act(async () => recommendation.resolve({ model: 'gemini-recommendation' }))
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(false)
    )
    expect(screen.getByRole('combobox', { name: 'Model' }).textContent).toBe(chosen)
    expect(screen.getByRole('combobox', { name: 'Provider' }).textContent).toBe(
      target === 'another provider' ? 'Anthropic' : 'Gemini'
    )
    expect(api.setModelAssignment).not.toHaveBeenCalled()
  }
)
