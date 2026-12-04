// @vitest-environment jsdom

import type { ModelOptionsResult } from '@hermes/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useChatBarState } from '@/app/chat/use-chat-bar-state'
import { getGlobalModelOptions } from '@/hermes'
import { queryClient } from '@/lib/query-client'

import {
  cachedDeclaredEffortLevels,
  catalogProviderMatches,
  customDefaultSupersedesPick,
  moaPickRemoved,
  modelOptionsQueryKey,
  persistentReasoningOffered,
  requestModelOptions
} from './model-options'
import { cachedProfileModelOptions } from './model-options-cache'

const globalOptions = { model: 'hermes-4', provider: 'nous', providers: [] }

vi.mock('@/hermes', () => ({
  getGlobalModelOptions: vi.fn(() => Promise.resolve(globalOptions))
}))

describe('requestModelOptions', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('uses the connected gateway even before a session exists', async () => {
    const gatewayPayload = {
      model: 'BeastMode',
      provider: 'moa',
      providers: [{ models: ['BeastMode'], name: 'Mixture of Agents', slug: 'moa' }]
    }

    const gateway = {
      request: vi.fn(() => Promise.resolve(gatewayPayload))
    }

    await expect(requestModelOptions({ gateway: gateway as never, sessionId: null })).resolves.toBe(gatewayPayload)

    expect(gateway.request).toHaveBeenCalledWith('model.options', { explicit_only: true })
    expect(getGlobalModelOptions).not.toHaveBeenCalled()
  })

  it('keeps a gateway catalog with only an expired provider instead of falling back to REST', async () => {
    const payload = { providers: [{ models: [], name: 'Example', reauth_required: true, slug: 'example' }] }
    const gateway = { request: vi.fn().mockResolvedValue(payload) }
    await expect(requestModelOptions({ gateway: gateway as never })).resolves.toBe(payload)
    expect(getGlobalModelOptions).not.toHaveBeenCalled()
  })

  it('recovers an empty gateway catalog through profile-scoped REST without replacing the session selection', async () => {
    const gatewayPayload = { model: 'hermes-local', provider: 'hermes-local' }

    const restPayload = {
      model: 'profile-default',
      provider: 'openai-codex',
      providers: [{ models: ['hermes-local'], name: 'Hermes Local vLLM', slug: 'hermes-local' }]
    }

    const gateway = {
      request: vi.fn(() => Promise.resolve(gatewayPayload))
    }

    vi.mocked(getGlobalModelOptions).mockResolvedValueOnce(restPayload)

    await expect(requestModelOptions({ gateway: gateway as never, sessionId: 'session-1' })).resolves.toEqual({
      ...restPayload,
      model: 'hermes-local',
      provider: 'hermes-local'
    })

    expect(getGlobalModelOptions).toHaveBeenCalledWith({ explicitOnly: true })
  })

  it('never borrows a profile allowance when REST recovers a session catalog', async () => {
    const row = { models: ['m'], name: 'OpenRouter', slug: 'openrouter' }
    const usage = { windows: [{ label: 'quota', used_percent: 92 }] }
    const profile = { model: 'm', provider: 'openrouter', providers: [{ ...row, usage }] }
    const gateway = { request: vi.fn(() => Promise.reject(new Error('offline'))) }

    vi.mocked(getGlobalModelOptions)
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce(profile)
    await expect(requestModelOptions({ gateway: gateway as never, sessionId: 'resumed' })).resolves.toEqual({
      ...profile,
      providers: [row]
    })
    await expect(requestModelOptions({ sessionId: 'resumed' })).resolves.toEqual({ ...profile, providers: [row] })
    await expect(requestModelOptions({})).resolves.toEqual(profile)
  })

  it('recovers through profile-scoped REST when the gateway catalog request fails', async () => {
    const restPayload = {
      model: 'hermes-local',
      provider: 'hermes-local',
      providers: [{ models: ['hermes-local'], name: 'Hermes Local vLLM', slug: 'hermes-local' }]
    }

    const gateway = {
      request: vi.fn(() => Promise.reject(new Error('gateway request unavailable')))
    }

    vi.mocked(getGlobalModelOptions).mockResolvedValueOnce(restPayload)

    await expect(requestModelOptions({ gateway: gateway as never, sessionId: 'session-1' })).resolves.toEqual(
      restPayload
    )
    expect(getGlobalModelOptions).toHaveBeenCalledWith({ explicitOnly: true })
  })

  it('preserves the gateway error when its REST recovery path also fails', async () => {
    const gatewayError = new Error('gateway request unavailable')

    const gateway = {
      request: vi.fn(() => Promise.reject(gatewayError))
    }

    vi.mocked(getGlobalModelOptions).mockRejectedValueOnce(new Error('REST request unavailable'))

    await expect(requestModelOptions({ gateway: gateway as never })).rejects.toBe(gatewayError)
  })

  it('keeps the gateway result when both catalog paths have no selectable models', async () => {
    const gatewayPayload = { model: 'hermes-local', provider: 'hermes-local', providers: [] }

    const gateway = {
      request: vi.fn(() => Promise.resolve(gatewayPayload))
    }

    await expect(requestModelOptions({ gateway: gateway as never })).resolves.toBe(gatewayPayload)
  })

  it('passes the active session id and refresh flag through the gateway', async () => {
    const gateway = {
      request: vi.fn(() => Promise.resolve(globalOptions))
    }

    await requestModelOptions({ gateway: gateway as never, refresh: true, sessionId: 'session-1' })

    expect(gateway.request).toHaveBeenCalledWith('model.options', {
      explicit_only: true,
      refresh: true,
      session_id: 'session-1'
    })
    expect(getGlobalModelOptions).toHaveBeenCalledWith({ explicitOnly: true, refresh: true })
  })

  it('passes the catalog owner profile through the shared gateway RPC', async () => {
    const gateway = {
      request: vi.fn(() => Promise.resolve(globalOptions))
    }

    await requestModelOptions({ gateway: gateway as never, profile: 'fred-work' })

    expect(gateway.request).toHaveBeenCalledWith('model.options', {
      explicit_only: true,
      profile: 'fred-work'
    })
  })

  it('falls back to REST when no gateway is connected', async () => {
    await requestModelOptions({ refresh: true })

    expect(getGlobalModelOptions).toHaveBeenCalledWith({ explicitOnly: true, refresh: true })
  })

  it('prefers an owner-routed request over the ambient gateway socket', async () => {
    const gatewayPayload = {
      model: 'chrome-model',
      provider: 'nous',
      providers: [{ models: ['chrome-model'], name: 'Nous', slug: 'nous' }]
    }

    const routedPayload = {
      model: 'berry-model',
      provider: 'openai',
      providers: [{ models: ['berry-model'], name: 'OpenAI', slug: 'openai' }]
    }

    const gateway = {
      request: vi.fn(() => Promise.resolve(gatewayPayload))
    }

    const request = vi.fn(() => Promise.resolve(routedPayload)) as unknown as <T>(
      method: string,
      params?: Record<string, unknown>
    ) => Promise<T>

    // The window's ambient profile must not ride along: the backend lets an
    // explicit profile override the session the owner already resolves.
    await expect(
      requestModelOptions({ gateway: gateway as never, profile: 'default', request, sessionId: 'tile-1' })
    ).resolves.toBe(routedPayload)

    expect(request).toHaveBeenCalledWith('model.options', { explicit_only: true, session_id: 'tile-1' })
    expect(gateway.request).not.toHaveBeenCalled()
  })

  it('does not recover an owner-routed failure through the ambient REST connection', async () => {
    const ownerError = new Error('owner gateway unavailable')
    const request = vi.fn(() => Promise.reject(ownerError))

    await expect(requestModelOptions({ profile: 'berry', request, sessionId: 'tile-1' })).rejects.toBe(ownerError)
    expect(getGlobalModelOptions).not.toHaveBeenCalled()
  })

  it('keeps an empty owner-routed catalog instead of replacing it from ambient REST', async () => {
    const ownerPayload = { model: 'berry-local', provider: 'hermes-local', providers: [] }

    const request = vi.fn(() => Promise.resolve(ownerPayload)) as unknown as <T>(
      method: string,
      params?: Record<string, unknown>
    ) => Promise<T>

    await expect(requestModelOptions({ profile: 'berry', request, sessionId: 'tile-1' })).resolves.toBe(ownerPayload)
    expect(getGlobalModelOptions).not.toHaveBeenCalled()
  })
})

describe('cachedProfileModelOptions', () => {
  const row = (slug: string, models: string[], isCurrent = false) => ({ is_current: isCurrent, models, name: slug, slug })

  it('seeds a cold session from the newest catalog of the same profile, without its session pick', () => {
    const client = new QueryClient()
    vi.useFakeTimers()

    try {
      vi.setSystemTime(1_000)
      client.setQueryData(modelOptionsQueryKey('default', 'old'), { providers: [row('openai', ['gpt-old'])] })
      vi.setSystemTime(2_000)
      client.setQueryData(modelOptionsQueryKey('default', 'recent'), {
        model: 'gpt-new',
        provider: 'openai',
        providers: [{ ...row('openai', ['gpt-new'], true), usage: { on_demand: true } }]
      })
    } finally {
      vi.useRealTimers()
    }

    expect(cachedProfileModelOptions(client, 'default')).toEqual({
      providers: [{ models: ['gpt-new'], name: 'openai', slug: 'openai' }]
    })
  })

  it('does not seed a cold session from provider shells with no selectable models', () => {
    const client = new QueryClient()
    client.setQueryData(modelOptionsQueryKey('default', 'earlier-session'), {
      providers: [row('openai', [])]
    })

    expect(cachedProfileModelOptions(client, 'default')).toBeUndefined()
  })

  it('never borrows another profile or registry connection catalog', () => {
    const client = new QueryClient()

    client.setQueryData(modelOptionsQueryKey('compass', 'session-1'), { providers: [row('a', ['a/model'])] })
    client.setQueryData(modelOptionsQueryKey('default', 'session-1', 'source-b'), { providers: [row('b', ['b/m'])] })

    expect(cachedProfileModelOptions(client, 'default')).toBeUndefined()
    expect(cachedProfileModelOptions(client, 'default', 'source-a')).toBeUndefined()
    expect(cachedProfileModelOptions(client, 'default', 'source-b')?.providers[0]?.slug).toBe('b')
  })
})

describe('the chat bar on a cold session', () => {
  const currentKey = modelOptionsQueryKey('research', 'new-session', 'source-a')
  const catalog = (...models: string[]): ModelOptionsResult => ({
    providers: [{ models, name: 'Sample', slug: 'sample' }]
  })

  function renderChatBar(
    client: QueryClient,
    request: (method: string, params?: Record<string, unknown>) => Promise<ModelOptionsResult>
  ) {
    return renderHook(
      () =>
        useChatBarState({
          activeGatewayProfile: 'default',
          activeSessionId: 'new-session',
          contextSuggestions: [],
          currentModel: '',
          currentProvider: '',
          gateway: null,
          gatewayOpen: true,
          modelOptionsOwnerConnectionId: 'source-a',
          modelOptionsProfile: 'research',
          requestModelOptionsForOwner: <T>(method: string, params?: Record<string, unknown>) =>
            request(method, params) as Promise<T>
        }),
      { wrapper: ({ children }) => createElement(QueryClientProvider, { client }, children) }
    )
  }

  it('shows the newest eligible catalog without the old pick until the owner replies', async () => {
    const client = new QueryClient()
    const reply = Promise.withResolvers<ModelOptionsResult>()
    const request = vi.fn(() => reply.promise)

    client.setQueryData(modelOptionsQueryKey('research', 'earlier', 'source-a'), catalog('earlier-option'), {
      updatedAt: 1_000
    })
    client.setQueryData(
      modelOptionsQueryKey('research', 'latest', 'source-a'),
      {
        model: 'old-pick',
        provider: 'second',
        providers: [
          { models: ['latest-option'], name: 'First', slug: 'first' },
          { is_current: true, models: ['second-option'], name: 'Second', slug: 'second' }
        ]
      },
      { updatedAt: 2_000 }
    )
    client.setQueryData(modelOptionsQueryKey('research', 'shell', 'source-a'), catalog(), { updatedAt: 3_000 })
    client.setQueryData(modelOptionsQueryKey('research', 'foreign-owner', 'source-b'), catalog('wrong-owner'), {
      updatedAt: 4_000
    })
    client.setQueryData(modelOptionsQueryKey('default', 'foreign-profile', 'source-a'), catalog('wrong-profile'), {
      updatedAt: 5_000
    })

    const { result } = renderChatBar(client, request)

    expect(result.current.model.quickModels?.map(option => option.model)).toEqual(['latest-option', 'second-option'])
    expect(result.current.model).toMatchObject({ model: '', provider: '' })
    expect(client.getQueryData(currentKey)).toBeUndefined()
    expect(request).toHaveBeenCalledExactlyOnceWith('model.options', { explicit_only: true, session_id: 'new-session' })

    const fresh = { ...catalog('fresh-option'), model: 'fresh-option', provider: 'sample' }
    await act(async () => reply.resolve(fresh))

    await waitFor(() => expect(result.current.model.quickModels?.map(option => option.model)).toEqual(['fresh-option']))
    expect(client.getQueryData(currentKey)).toEqual(fresh)
  })

  it.each(['empty', 'out of scope'])('waits for the owner when the cache is %s', async state => {
    const client = new QueryClient()
    const reply = Promise.withResolvers<ModelOptionsResult>()

    if (state === 'out of scope') {
      client.setQueryData(modelOptionsQueryKey('research', 'earlier', 'source-b'), catalog('wrong-owner'))
      client.setQueryData(modelOptionsQueryKey('default', 'earlier', 'source-a'), catalog('wrong-profile'))
    }

    const { result } = renderChatBar(client, () => reply.promise)

    expect(result.current.model.quickModels).toEqual([])
    expect(client.getQueryData(currentKey)).toBeUndefined()

    await act(async () => reply.resolve(catalog('fresh-option')))
    await waitFor(() => expect(result.current.model.quickModels?.map(option => option.model)).toEqual(['fresh-option']))
  })
})

describe('modelOptionsQueryKey', () => {
  it('isolates new-chat catalogs by active gateway profile', () => {
    expect(modelOptionsQueryKey('default')).not.toEqual(modelOptionsQueryKey('compass'))
  })

  it('keeps session catalogs inside the owning profile namespace', () => {
    expect(modelOptionsQueryKey(' compass ', 'session-1')).toEqual(modelOptionsQueryKey('compass', 'session-1'))
    expect(modelOptionsQueryKey('compass', 'session-1')).not.toEqual(modelOptionsQueryKey('default', 'session-1'))
  })

  it('isolates identical profile and session names across registry connections', () => {
    const sourceAKey = modelOptionsQueryKey('default', 'session-1', 'source-a')
    const sourceBKey = modelOptionsQueryKey('default', 'session-1', 'source-b')
    const queryClient = new QueryClient()

    expect(sourceAKey).not.toEqual(sourceBKey)
    queryClient.setQueryData(sourceAKey, { providers: [{ models: ['a/model'], slug: 'a' }] })
    queryClient.setQueryData(sourceBKey, { providers: [{ models: ['b/model'], slug: 'b' }] })

    expect(queryClient.getQueryData(sourceAKey)).toMatchObject({ providers: [{ models: ['a/model'] }] })
    expect(queryClient.getQueryData(sourceBKey)).toMatchObject({ providers: [{ models: ['b/model'] }] })
  })
})

describe('cachedDeclaredEffortLevels', () => {
  const catalog = (levels: string[]) => ({
    providers: [{ capabilities: { m: { reasoning_efforts: levels } }, models: ['m'], name: 'Local', slug: 'local' }]
  })

  afterEach(() => queryClient.clear())

  it("reads only the owner's own catalog (#164122), never another profile's", () => {
    queryClient.setQueryData(modelOptionsQueryKey('other', null), catalog(['low', 'high']))
    expect(cachedDeclaredEffortLevels({ profile: 'work', sessionId: 's1' }, 'local', 'm')).toBeUndefined()

    queryClient.setQueryData(modelOptionsQueryKey('work', null), catalog(['medium', 'high']))
    expect(cachedDeclaredEffortLevels({ profile: 'work', sessionId: 's1' }, 'local', 'm')).toEqual(['medium', 'high'])

    queryClient.setQueryData(modelOptionsQueryKey('work', 's1'), catalog(['xhigh']))
    expect(cachedDeclaredEffortLevels({ profile: 'work', sessionId: 's1' }, 'local', 'm')).toEqual(['xhigh'])
  })
})

describe('catalogProviderMatches', () => {
  const cloudflare = {
    aliases: ['custom:cloudflare', 'cloudflare'],
    models: ['@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
    name: 'Cloudflare',
    slug: 'cloudflare'
  }

  it('matches slug, display name, and custom-provider aliases', () => {
    expect(catalogProviderMatches(cloudflare, 'cloudflare')).toBe(true)
    expect(catalogProviderMatches(cloudflare, 'Cloudflare')).toBe(true)
    expect(catalogProviderMatches(cloudflare, 'custom:cloudflare')).toBe(true)
    expect(catalogProviderMatches(cloudflare, 'openrouter')).toBe(false)
  })
})

describe('moaPickRemoved', () => {
  const providers = [
    { models: ['deepseek-v4-pro'], name: 'DeepSeek', slug: 'deepseek' },
    { models: ['default', 'balanced'], name: 'Mixture of Agents', slug: 'moa' }
  ]

  it('flags a manual moa pick when the populated catalog has no moa row (#90244)', () => {
    const noMoa = [providers[0]]
    expect(moaPickRemoved({ providers: noMoa }, 'moa', 'default')).toBe(true)
  })

  it('flags a manual moa pick whose preset the moa row no longer lists', () => {
    expect(moaPickRemoved({ providers }, 'moa', 'retired-preset')).toBe(true)
  })

  it('keeps a manual moa pick while the catalog still offers the preset', () => {
    expect(moaPickRemoved({ providers }, 'moa', 'default')).toBe(false)
    expect(moaPickRemoved({ providers }, 'MOA', 'balanced')).toBe(false)
  })

  it('never clobbers while the catalog is unavailable or loading', () => {
    expect(moaPickRemoved(undefined, 'moa', 'default')).toBe(false)
    expect(moaPickRemoved({ providers: [] }, 'moa', 'default')).toBe(false)
    expect(moaPickRemoved({ providers: undefined }, 'moa', 'default')).toBe(false)
  })

  it('leaves every non-moa provider to the sticky-pick design', () => {
    // A custom slug the catalog lacks is the user's choice, not a removal
    // (d595e636c83: picks are never retargeted from catalog membership).
    expect(moaPickRemoved({ providers: [providers[0]] }, 'deepseek', 'deepseek-v4.1-flash')).toBe(false)
    expect(moaPickRemoved({ providers: [providers[0]] }, 'custom', 'my-own-slug')).toBe(false)
    expect(moaPickRemoved({ providers: [providers[0]] }, '', 'default')).toBe(false)
  })
})

describe('customDefaultSupersedesPick', () => {
  it('flags a bare pick the default has migrated to its custom-provider form (#81922)', () => {
    // The wire payload for `nvidia` builds the NATIVE provider and drops the
    // custom entry's extra_body; `custom:nvidia` is the same endpoint.
    expect(customDefaultSupersedesPick('nvidia', 'custom:nvidia')).toBe(true)
    expect(customDefaultSupersedesPick('  NVIDIA ', 'Custom:NVIDIA')).toBe(true)
  })

  it('keeps a pick that already names the custom entry, or a different provider', () => {
    expect(customDefaultSupersedesPick('custom:nvidia', 'custom:nvidia')).toBe(false)
    expect(customDefaultSupersedesPick('custom:relay', 'custom:nvidia')).toBe(false)
    expect(customDefaultSupersedesPick('anthropic', 'custom:nvidia')).toBe(false)
  })

  it('never fires for a non-custom default or an empty pick', () => {
    expect(customDefaultSupersedesPick('nvidia', 'nvidia')).toBe(false)
    expect(customDefaultSupersedesPick('custom', 'custom')).toBe(false)
    expect(customDefaultSupersedesPick('nvidia', 'openai-codex')).toBe(false)
    expect(customDefaultSupersedesPick('', 'custom:nvidia')).toBe(false)
    expect(customDefaultSupersedesPick('nvidia', 'custom:')).toBe(false)
  })
})

describe('persistentReasoningOffered (GPT-6.3 Astra Persistent)', () => {
  const caps = {
    'gpt-6.3-astra': { fast: false, persistent_reasoning: true, reasoning: true },
    'gpt-6.2-sol': { fast: false, reasoning: true },
    'gpt-6.2-sol-900k': { fast: false, reasoning: true }
  }

  it('answers only from the backend capability', () => {
    expect(persistentReasoningOffered(caps, 'gpt-6.3-astra')).toBe(true)
    expect(persistentReasoningOffered(caps, 'gpt-6.2-sol')).toBe(false)
    expect(persistentReasoningOffered(caps, 'gpt-6.3-astra-unknown')).toBe(false)
    expect(persistentReasoningOffered(undefined, 'gpt-6.3-astra')).toBe(false)
    expect(persistentReasoningOffered(caps, '')).toBe(false)
  })

  it('keeps Persistent on an unlisted -900k pick of an Astra base, never on other -900k ids', () => {
    expect(persistentReasoningOffered(caps, 'gpt-6.3-astra-900k')).toBe(true)
    expect(persistentReasoningOffered(caps, 'gpt-6.2-sol-900k')).toBe(false)
    expect(
      persistentReasoningOffered(
        { ...caps, 'gpt-6.3-astra-900k': { fast: false, reasoning: true } },
        'gpt-6.3-astra-900k'
      )
    ).toBe(false)
  })
})
