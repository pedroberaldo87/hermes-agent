import type { ModelOptionsResult } from '@hermes/shared'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'

import type * as Hermes from '@/hermes'
import { invalidateProfileScopedQueries, queryClient } from '@/lib/query-client'
import { clearNotifications } from '@/store/notifications'

import { useEnvCredentials } from '../settings/env-credentials'
import { ModelSelect } from '../settings/model-select'
import { ModelSettings } from '../settings/model-settings'
import { SettingsOwnerContext } from '../settings/profile-scope'
import type { MainModelApply } from '../settings/use-main-model-apply'

import { agentModelCatalogKey, preloadAgentModelCatalogs, useAgentModelMenu } from './agent-model-catalog'
import { AgentModelPicker } from './agent-model-picker'

const api = vi.hoisted(() => ({
  getAuxiliaryModels: vi.fn(),
  getEnvVars: vi.fn(),
  getGlobalModelInfo: vi.fn(),
  getGlobalModelOptions: vi.fn(),
  getHermesConfigRecord: vi.fn(),
  getMoaModels: vi.fn(),
  setEnvVar: vi.fn(),
  setModelAssignment: vi.fn()
}))
vi.mock('@/hermes', async original => ({ ...(await original<typeof Hermes>()), ...api }))

const OWNER = { connectionId: 'remote-a', profile: 'kipp' }
const OPUS = { provider: 'anthropic', model: 'claude/opus' }
const SOL = { provider: 'openai-codex', model: 'codex/sol-6.2' }
const initial: ModelOptionsResult = {
  providers: [
    { slug: OPUS.provider, name: 'Anthropic', authenticated: true, models: [OPUS.model, 'claude/sonnet'] },
    { slug: SOL.provider, name: 'Codex', authenticated: true, models: ['codex/astra'] }
  ]
}
const updated: ModelOptionsResult = {
  providers: [initial.providers[0]!, { ...initial.providers[1]!, models: ['codex/astra', SOL.model] }]
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
})

afterEach(() => {
  cleanup()
  queryClient.clear()
  clearNotifications()
  Object.values(api).forEach(mock => mock.mockReset())
  vi.useRealTimers()
})

it.each(['pill', 'settings'] as const)(
  'updates the open %s menu without touching its search or draft',
  async surface => {
    let finishInfo!: (value: typeof OPUS) => void
    let finishCatalog!: (value: ModelOptionsResult) => void
    api.getGlobalModelInfo.mockReturnValue(
      new Promise(done => {
        finishInfo = done
      })
    )
    api.getGlobalModelOptions
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(
        new Promise(done => {
          finishCatalog = done
        })
      )
      .mockResolvedValue(updated)
    api.getHermesConfigRecord.mockResolvedValue({})
    let savedRoute = OPUS
    api.getAuxiliaryModels.mockImplementation(async () => ({ main: savedRoute, tasks: [] }))
    api.getMoaModels.mockResolvedValue(null)
    api.setModelAssignment.mockImplementation(async () => {
      savedRoute = SOL

      return { ok: true, ...SOL }
    })
    const onApply = vi.fn((apply: MainModelApply) => apply(async () => undefined))

    if (surface === 'pill') {
      await preloadAgentModelCatalogs([OWNER])
    }
    render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <SettingsOwnerContext.Provider value={OWNER}>
            {surface === 'pill' ? (
              <AgentModelPicker
                onApply={onApply}
                onOpenSettings={() => {}}
                owner={OWNER}
                pending={false}
                saved={OPUS}
              />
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

    const provider = await screen.findByRole('combobox', { name: 'Provider' })
    fireEvent.click(provider)
    fireEvent.click(await screen.findByRole('option', { name: 'Codex' }))
    await waitFor(() => expect(provider.ownerDocument.activeElement).toBe(provider))
    expect(api.getGlobalModelOptions).toHaveBeenCalledExactlyOnceWith(undefined, OWNER)
    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }))
    const menu = screen.getByRole('dialog', { name: 'Model' })
    const search = within(menu).getByRole<HTMLInputElement>('combobox', { name: 'Search models' })
    expect(within(menu).getByRole('option', { name: 'codex/astra' })).toBeTruthy()
    fireEvent.change(search, { target: { value: 'sol' } })
    // The Webapp can finish session/profile startup while this menu is open.
    await act(async () => {
      invalidateProfileScopedQueries()
      await queryClient.invalidateQueries({ queryKey: ['model-options'] })
    })
    expect(api.getGlobalModelOptions).toHaveBeenCalledTimes(1)

    await within(menu).findByText('Updating models…', {}, { timeout: 2_000 })
    await vi.waitFor(() => expect(api.getGlobalModelOptions).toHaveBeenCalledTimes(2))
    await act(async () => {
      finishInfo(OPUS)
      finishCatalog(updated)
    })

    const sol = await within(menu).findByRole('option', { name: SOL.model })
    expect(search.value).toBe('sol')
    expect(search.ownerDocument.activeElement).toBe(search)
    expect(onApply).not.toHaveBeenCalled()
    expect(api.setModelAssignment).not.toHaveBeenCalled()
    fireEvent.click(sol)
    expect(screen.getByRole('combobox', { name: 'Provider' }).textContent).toBe('Codex')
    expect(screen.getByRole('combobox', { name: 'Model' }).textContent).toBe(SOL.model)
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    if (surface === 'pill') {
      expect(onApply).toHaveBeenCalledExactlyOnceWith(expect.any(Function))
    }
    expect(api.setModelAssignment).toHaveBeenCalledExactlyOnceWith({ ...SOL, scope: 'main' }, OWNER)
  }
)

it('pauses successful catalog reads without a false error and still surfaces a failed retry', async () => {
  vi.useFakeTimers()
  queryClient.setQueryData(agentModelCatalogKey(OWNER), updated)
  api.getGlobalModelOptions.mockResolvedValue(updated)
  function Picker() {
    const menu = useAgentModelMenu(OWNER, SOL.provider)
    return (
      <ModelSelect
        {...menu}
        models={['codex/astra', SOL.model]}
        onValueChange={vi.fn()}
        providerSlug={SOL.provider}
        searchable
        value=""
      />
    )
  }
  render(<Picker />)
  fireEvent.click(screen.getByRole('combobox', { name: 'Model' }))
  const search = screen.getByRole<HTMLInputElement>('combobox', { name: 'Search models' })
  fireEvent.change(search, { target: { value: 'sol' } })
  expect(screen.getByRole('status').textContent).toBe('Updating models…')
  await act(() => vi.advanceTimersByTimeAsync(8_000))
  expect(screen.getByRole('status').textContent).toBe('')
  expect(screen.getByRole('option', { name: SOL.model })).toBeTruthy()
  expect(search.value).toBe('sol')
  expect(search.ownerDocument.activeElement).toBe(search)
  expect(api.getGlobalModelOptions).toHaveBeenCalledTimes(4)
  expect(queryClient.getQueryData(agentModelCatalogKey(OWNER))).toEqual(updated)

  api.getGlobalModelOptions.mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }))
  expect(screen.getByRole('status').textContent).toBe('Updating models…')
  await act(() => vi.advanceTimersByTimeAsync(400))
  expect(screen.getByRole('status').textContent).toBe('Could not load models')
  expect(screen.getByRole('option', { name: SOL.model })).toBeTruthy()
  expect(queryClient.getQueryData(agentModelCatalogKey(OWNER))).toEqual(updated)

  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  fireEvent.keyDown(search, { key: 'Escape' })
  await act(() => vi.advanceTimersByTimeAsync(8_000))
  expect(api.getGlobalModelOptions).toHaveBeenCalledTimes(5)
})

it('does not schedule another read after the provider or owner changes mid-request', async () => {
  vi.useFakeTimers()
  let finish!: (reply: ModelOptionsResult) => void
  api.getGlobalModelOptions.mockReturnValueOnce(
    new Promise(done => {
      finish = done
    })
  )
  const { result, rerender } = renderHook(({ owner, slug }) => useAgentModelMenu(owner, slug), {
    initialProps: { owner: OWNER, slug: SOL.provider }
  })
  act(() => result.current.onOpenChange(true))
  await act(() => vi.advanceTimersByTimeAsync(400))
  rerender({ owner: { ...OWNER, connectionId: 'remote-b' }, slug: OPUS.provider })
  await act(async () => finish(updated))
  await act(() => vi.advanceTimersByTimeAsync(8_000))
  expect(api.getGlobalModelOptions).toHaveBeenCalledExactlyOnceWith(undefined, OWNER)
  expect(result.current.catalogStatus).toBeUndefined()
})

it('filters the agent settings catalog with a dedicated search field', async () => {
  api.getAuxiliaryModels.mockResolvedValue({ main: OPUS, tasks: [] })
  api.getGlobalModelInfo.mockResolvedValue(OPUS)
  api.getGlobalModelOptions.mockResolvedValue(initial)
  api.getHermesConfigRecord.mockResolvedValue({})
  api.getMoaModels.mockResolvedValue(null)

  render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <SettingsOwnerContext.Provider value={OWNER}>
          <ModelSettings agentLayout subpage="main" />
        </SettingsOwnerContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Model' }))
  const model = await screen.findByRole('combobox', { name: 'Model' })
  await waitFor(() => expect(model.textContent).toBe(OPUS.model))
  fireEvent.click(model)
  const search = screen.queryByRole<HTMLInputElement>('combobox', { name: 'Search models' })
  expect(search).not.toBeNull()
  fireEvent.change(search!, { target: { value: 'sonnet' } })
  expect(screen.getByRole('option', { name: 'claude/sonnet' })).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole('option', { name: OPUS.model })).toBeNull())
  expect(api.setModelAssignment).not.toHaveBeenCalled()
})

it('refreshes the account list and clears the model catalog only after a successful credential write', async () => {
  const catalogKey = ['agent-model-catalog', OWNER.connectionId, OWNER.profile]
  const searchKey = ['desktop-settings-search-env-vars', OWNER.profile]
  queryClient.setQueryData(catalogKey, initial)
  queryClient.setQueryData(searchKey, {})
  api.getEnvVars.mockResolvedValue({})
  api.setEnvVar.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
  const onCredentialsChanged = vi.fn()
  const { result } = renderHook(() => useEnvCredentials(OWNER.profile, { onCredentialsChanged }))
  await waitFor(() => expect(result.current.vars).toEqual({}))

  await act(async () => {
    expect(await result.current.saveValue('TEST_PROVIDER_KEY', 'fixture-value')).toMatchObject({ ok: false })
  })
  expect(queryClient.getQueryData(catalogKey)).toEqual(initial)
  expect(queryClient.getQueryState(searchKey)?.isInvalidated).toBe(false)
  expect(onCredentialsChanged).not.toHaveBeenCalled()

  await act(async () => {
    expect(await result.current.saveValue('TEST_PROVIDER_KEY', 'fixture-value')).toEqual({ ok: true })
  })
  expect(onCredentialsChanged).toHaveBeenCalledTimes(1)
  expect(queryClient.getQueryState(searchKey)?.isInvalidated).toBe(true)
  expect(queryClient.getQueryData(catalogKey)).toBeUndefined()
})
