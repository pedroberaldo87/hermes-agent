import { atom } from 'nanostores'

import { readJson, writeJson } from '@/lib/storage'

import type { SessionOwnerRoute } from './session-request-router'

export type TabTitleOwner = Pick<SessionOwnerRoute, 'connectionId' | 'profile'>

export interface RememberedTabTitle {
  id: string
  text: string
  named: boolean
  startedAt: number
  lastActive?: number
  segment: number
  durable?: boolean
  superseded?: string[]
}

const STORAGE_KEY = 'hermes.desktop.sessionTabTitles.v1'
const ALIAS_LIMIT = 512
const OLD_TITLE_LIMIT = 4
const titleKey = (owner: TabTitleOwner, id: string) => JSON.stringify([owner.connectionId, owner.profile, id])
let cache: Map<string, RememberedTabTitle> | undefined

export const $sessionTabTitleReceipt = atom(0)

export const tabTitleActivity = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

function decodeCache(): Map<string, RememberedTabTitle> {
  const raw = readJson<unknown>(STORAGE_KEY)
  const entries = new Map<string, RememberedTabTitle>()
  if (!Array.isArray(raw)) {
    return entries
  }
  for (const pair of raw.slice(-ALIAS_LIMIT)) {
    if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !pair[1]) {
      continue
    }
    const { id, text, startedAt, lastActive, segment, superseded } = pair[1] as Partial<RememberedTabTitle>
    if (typeof id === 'string' && typeof text === 'string' && typeof startedAt === 'number' && typeof segment === 'number') {
      entries.set(pair[0], {
        id, text, startedAt, lastActive: tabTitleActivity(lastActive), segment, named: true, durable: true,
        superseded: Array.isArray(superseded)
          ? superseded.filter((name): name is string => typeof name === 'string').slice(-OLD_TITLE_LIMIT)
          : undefined
      })
    }
  }
  return entries
}

function titles(): Map<string, RememberedTabTitle> {
  return cache ??= decodeCache()
}

export const rememberedTabTitle = (owner: TabTitleOwner, id: string): RememberedTabTitle | undefined =>
  titles().get(titleKey(owner, id))

function limit(entries: Map<string, RememberedTabTitle>): void {
  while (entries.size > ALIAS_LIMIT) {
    const first = entries.keys().next().value
    if (first !== undefined) {
      entries.delete(first)
    }
  }
}

function save(changes: Map<string, RememberedTabTitle | null>): void {
  if (!changes.size) {
    return
  }
  // Other Desktop windows keep unrelated owner buckets in the same storage.
  const stored = decodeCache()
  for (const [key, title] of changes) {
    stored.delete(key)
    if (title) {
      stored.set(key, title)
    }
  }
  limit(stored)
  writeJson(STORAGE_KEY, [...stored])
}

/** Remember titles, never drafts, previews or transcript rows. */
export function rememberTabTitle(owner: TabTitleOwner, ids: Iterable<string>, title: RememberedTabTitle): void {
  const entries = titles()
  const changes = new Map<string, RememberedTabTitle | null>()
  for (const id of ids) {
    const key = titleKey(owner, id)
    const old = entries.get(key)
    if (old === title || (old && JSON.stringify(old) === JSON.stringify(title))) {
      continue
    }
    entries.delete(key)
    entries.set(key, title)
    if (title.durable) {
      changes.set(key, title)
    }
  }
  limit(entries)
  save(changes)
}

export function confirmTabTitle(
  owner: TabTitleOwner,
  ids: Set<string>,
  record: Pick<RememberedTabTitle, 'id' | 'startedAt' | 'segment'>,
  text: string,
  previousNames: string[]
): void {
  const prior = [...ids].flatMap(id => rememberedTabTitle(owner, id) ?? [])
  // A runtime rotation may have recorded aliases the current list no longer contains.
  const prefix = titleKey(owner, '').slice(0, -3)
  for (const [key, value] of titles()) {
    if (key.startsWith(prefix) && prior.some(old => old.id === value.id)) {
      ids.add((JSON.parse(key) as [string, string, string])[2])
    }
  }
  const superseded = [...new Set([
    ...prior.flatMap(old => old.superseded ?? []),
    ...prior.filter(old => old.durable).map(old => old.text),
    ...previousNames
  ].filter(name => name && name !== text))].slice(-OLD_TITLE_LIMIT)
  rememberTabTitle(owner, ids, { ...record, text, named: true, durable: true, superseded })
}

export function rekeyTabTitlesForProfile(owner: TabTitleOwner, nextProfile: string | null): void {
  const prefix = titleKey(owner, '').slice(0, -3)
  const entries = titles()
  const changes = new Map<string, RememberedTabTitle | null>()
  for (const [key, title] of decodeCache()) {
    if (key.startsWith(prefix) && !entries.has(key)) {
      entries.set(key, title)
    }
  }
  for (const [key, title] of [...entries]) {
    if (!key.startsWith(prefix)) {
      continue
    }
    entries.delete(key)
    changes.set(key, null)
    if (nextProfile) {
      const id = (JSON.parse(key) as [string, string, string])[2]
      const nextKey = titleKey({ ...owner, profile: nextProfile }, id)
      entries.set(nextKey, title)
      if (title.durable) {
        changes.set(nextKey, title)
      }
    }
  }
  limit(entries)
  save(changes)
}