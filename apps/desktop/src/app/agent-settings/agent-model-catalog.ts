import type { ModelOptionProvider } from '@hermes/shared'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { getGlobalModelOptions, getHermesConfigRecord } from '@/hermes'
import { AGENT_MODEL_CATALOG_ROOT, queryClient } from '@/lib/query-client'

import { configRecordKey, shareConfigRecord } from '../hooks/config-record-key'

import type { AgentRouteOwner } from './data'

const EMPTY: ModelOptionProvider[] = []
const TTL_MS = 30_000
const MAX_READS = 2
const RETRY_DELAYS = [400, 800, 1_600, 3_200]
const MENU_BUDGET_MS = 8_000

export const agentModelCatalogKey = ({ connectionId, profile }: AgentRouteOwner) =>
  [AGENT_MODEL_CATALOG_ROOT, connectionId, profile] as const

interface QueuedRead {
  key: string
  background: boolean
  run: () => Promise<void>
}

const queued: QueuedRead[] = []
let active = 0

function drainReads() {
  while (active < MAX_READS && queued.length) {
    const foreground = queued.findIndex(entry => !entry.background)
    const [next] = queued.splice(Math.max(0, foreground), 1)

    if (next) {
      active += 1
      void next.run().finally(() => {
        active -= 1
        drainReads()
      })
    }
  }
}

function prioritize(owner: AgentRouteOwner) {
  const key = JSON.stringify(agentModelCatalogKey(owner))

  for (const pending of queued) {
    if (pending.key === key) {
      pending.background = false
    }
  }
}

/** One agent's reads (catalog and config) share the queue entry key, so a click prioritizes both. */
function queueAgentRead<T>(owner: AgentRouteOwner, background: boolean, signal: AbortSignal, read: () => Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    const entry: QueuedRead = {
      key: JSON.stringify(agentModelCatalogKey(owner)),
      background,
      run: async () => {
        signal.removeEventListener('abort', abort)

        try {
          signal.throwIfAborted()
          resolve(await read())
        } catch (err) {
          reject(err)
        }
      }
    }

    function abort() {
      const index = queued.indexOf(entry)

      if (index !== -1) {
        queued.splice(index, 1)
      }

      reject(signal.reason)
    }

    queued.push(entry)
    signal.addEventListener('abort', abort, { once: true })
    drainReads()
  })
}

function catalogQuery(owner: AgentRouteOwner, background = false) {
  return {
    queryKey: agentModelCatalogKey(owner),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      queueAgentRead(owner, background, signal, () => getGlobalModelOptions(undefined, owner)),
    staleTime: TTL_MS,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    // The shared chat query preserves stale Nous metadata; do not merge any old account rows here.
    structuralSharing: true
  }
}

export function readAgentModelCatalog(owner: AgentRouteOwner, revalidate = false) {
  prioritize(owner)
  const query = catalogQuery(owner)

  return queryClient.fetchQuery({ ...query, staleTime: revalidate ? 0 : query.staleTime })
}

/** The picker's reasoning/speed rows read the agent's config record; preloading it with the catalog
 *  lets the popover open whole instead of painting those rows seconds after Provider and Model. */
function preloadAgentConfig(owner: AgentRouteOwner) {
  return queryClient.fetchQuery({
    // The owner pins its connection, so the key is the one the picker's hook reads (no store needed).
    queryKey: configRecordKey(owner, owner.connectionId),
    queryFn: ({ signal }) => queueAgentRead(owner, true, signal, () => getHermesConfigRecord(owner)),
    staleTime: TTL_MS,
    retry: false,
    structuralSharing: shareConfigRecord
  })
}

/** Every catalog is queued before any config record: the two reads share the queue's slots, and an
 *  agent's config read must not hold one while another agent's catalog waits behind it. */
export function preloadAgentModelCatalogs(owners: readonly AgentRouteOwner[]) {
  return Promise.allSettled([
    ...owners.map(owner => queryClient.fetchQuery(catalogQuery(owner, true))),
    ...owners.map(owner => preloadAgentConfig(owner))
  ])
}

/** An inline credential write has no env-credentials component around to invalidate for it. */
export async function invalidateAgentModelCatalog(owner: AgentRouteOwner) {
  await queryClient.resetQueries({ exact: true, queryKey: agentModelCatalogKey(owner) })
}

const NO_OWNER = { connectionId: '', profile: '' }

export function useAgentModelCatalog(owner: AgentRouteOwner | undefined) {
  const query = useQuery({ ...catalogQuery(owner ?? NO_OWNER), enabled: !!owner }, queryClient)

  useEffect(() => {
    if (owner) {
      prioritize(owner)
    }
  }, [owner])

  return {
    providers: query.data?.providers ?? EMPTY,
    hasData: !!query.data,
    error: query.error,
    retry: () => owner && void readAgentModelCatalog(owner, true).catch(() => undefined)
  }
}

/** The legacy response has no per-provider completion signal. Read only while this menu is open,
 * and stop at a fixed budget rather than treating list size, equality, or pricing as completion. */
export function useAgentModelMenu(owner: AgentRouteOwner | undefined, providerSlug: string | undefined) {
  const connectionId = owner?.connectionId
  const profile = owner?.profile
  const key = connectionId && profile && providerSlug && JSON.stringify([connectionId, profile, providerSlug])
  const [openFor, setOpenFor] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [settled, setSettled] = useState<{ attempt: number; status: 'error' | 'paused' } | null>(null)
  const open = !!key && openFor === key

  useEffect(() => {
    if (!key) {
      setOpenFor(null)
    }
  }, [key])

  useEffect(() => {
    if (!open || !key || !connectionId || !profile) {
      return
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    let receivedCatalog = false
    const stop = () => {
      stopped = true
      clearTimeout(timer)
    }
    const finish = (status: 'error' | 'paused') => {
      stop()
      clearTimeout(deadline)
      setSettled({ attempt, status })
    }
    const deadline = setTimeout(() => finish(receivedCatalog ? 'paused' : 'error'), MENU_BUDGET_MS)
    let index = 0

    const next = () => {
      const delay = RETRY_DELAYS[index++]

      if (delay === undefined) {
        finish('paused')
        return
      }

      timer = setTimeout(() => {
        void readAgentModelCatalog({ connectionId, profile }, true).then(
          () => {
            if (!stopped) {
              receivedCatalog = true
              next()
            }
          },
          () => !stopped && finish('error')
        )
      }, delay)
    }

    next()

    return () => {
      stop()
      clearTimeout(deadline)
    }
  }, [attempt, connectionId, key, open, profile])

  return {
    catalogStatus: open ? (settled?.attempt === attempt ? settled.status : 'refreshing') : undefined,
    onOpenChange: (value: boolean) => {
      setOpenFor(value && key ? key : null)

      if (value) {
        setAttempt(previous => previous + 1)
      }
    },
    onRetry: () => setAttempt(previous => previous + 1)
  } as const
}
