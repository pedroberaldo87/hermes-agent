import type { ModelOptionsResult } from '@hermes/shared'
import { afterEach, expect, it, vi } from 'vitest'

import { queryClient, resetAgentModelCatalogs } from '@/lib/query-client'

import * as catalog from './agent-model-catalog'

const read = vi.hoisted(() => vi.fn())
vi.mock('@/hermes', () => ({ getGlobalModelOptions: read }))

const owner = (profile: string, connectionId = 'local') => ({ connectionId, profile })
const reply = (model: string): ModelOptionsResult => ({
  providers: [{ slug: 'openai-codex', name: 'Codex', models: [model] }]
})

function deferred() {
  let resolve!: (value: ModelOptionsResult) => void
  const promise = new Promise<ModelOptionsResult>(done => {
    resolve = done
  })

  return { promise, resolve }
}

afterEach(() => {
  queryClient.clear()
  read.mockReset()
})

it('caps concurrent preloads at two and promotes an open card without duplicating its read', async () => {
  const one = deferred()
  const two = deferred()
  read.mockReturnValueOnce(one.promise).mockReturnValueOnce(two.promise).mockResolvedValue(reply('astra'))
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(profile => owner(profile)) as ReturnType<typeof owner>[]
  const preload = catalog.preloadAgentModelCatalogs([a!, b!, c!, d!])
  const checked = catalog.readAgentModelCatalog(d!)

  expect(read.mock.calls).toEqual([
    [undefined, a],
    [undefined, b]
  ])
  one.resolve(reply('astra'))
  await checked
  expect(read.mock.calls[2]).toEqual([undefined, d])
  two.resolve(reply('astra'))
  await preload
  expect(read.mock.calls).toEqual([
    [undefined, a],
    [undefined, b],
    [undefined, d],
    [undefined, c]
  ])
})

it('reuses a warm read only for the exact connection and profile, never the chat catalog', async () => {
  const kipp = owner('kipp', 'remote-a')
  queryClient.setQueryData(['model-options', 'kipp', 'global', 'owner', 'remote-a'], reply('chat'))
  read.mockResolvedValueOnce(reply('astra')).mockResolvedValueOnce(reply('sol')).mockResolvedValueOnce(reply('opus'))

  await catalog.preloadAgentModelCatalogs([kipp])
  await expect(catalog.readAgentModelCatalog(kipp)).resolves.toEqual(reply('astra'))
  await expect(catalog.readAgentModelCatalog(owner('kipp', 'remote-b'))).resolves.toEqual(reply('sol'))
  await expect(catalog.readAgentModelCatalog(owner('other', 'remote-a'))).resolves.toEqual(reply('opus'))
  expect(read).toHaveBeenCalledTimes(3)
})

it('discards reads started before credential invalidation', async () => {
  const kipp = owner('kipp')
  const old = deferred()
  read.mockReturnValueOnce(old.promise).mockResolvedValueOnce(reply('new-account'))
  const previous = catalog.readAgentModelCatalog(kipp).catch(() => undefined)

  await resetAgentModelCatalogs()
  await expect(catalog.readAgentModelCatalog(kipp)).resolves.toEqual(reply('new-account'))
  old.resolve(reply('old-account'))
  await previous
  await expect(catalog.readAgentModelCatalog(kipp)).resolves.toEqual(reply('new-account'))
})

it('evicts a warm account catalog when credentials are removed', async () => {
  const kipp = owner('kipp')
  read.mockResolvedValueOnce(reply('previous-account')).mockResolvedValueOnce({ providers: [] })
  await catalog.preloadAgentModelCatalogs([kipp])

  await resetAgentModelCatalogs()
  expect(queryClient.getQueryData(catalog.agentModelCatalogKey(kipp))).toBeUndefined()
  await expect(catalog.readAgentModelCatalog(kipp)).resolves.toEqual({ providers: [] })
})
