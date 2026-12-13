import { readJson, writeJson } from '@/lib/storage'

import type { SessionOwnerRoute } from './session-request-router'

// A restored tab can name its chat before (or without) its machine answering. Keyed by the exact
// owner: the same stored id on another machine or agent is another chat.
const STORAGE_KEY = 'hermes.desktop.sessionTabTitles.v1'
const LIMIT = 512

type Owner = Pick<SessionOwnerRoute, 'connectionId' | 'profile'>

let cache: Map<string, string> | undefined

function titles(): Map<string, string> {
  if (!cache) {
    const saved = readJson<unknown>(STORAGE_KEY)

    cache = new Map(
      (Array.isArray(saved) ? saved : []).flatMap(pair =>
        typeof pair?.[0] === 'string' && typeof pair[1]?.text === 'string'
          ? [[pair[0], pair[1].text] as [string, string]]
          : []
      )
    )
  }

  return cache
}

const titleKey = (owner: Owner, id: string) => JSON.stringify([owner.connectionId, owner.profile, id])

export const rememberedTabTitle = (owner: Owner | undefined, id: string): string | undefined =>
  owner && titles().get(titleKey(owner, id))

/** `title` undefined forgets: the row answered and has no name. */
export function rememberTabTitle(owner: Owner | undefined, id: string, title: string | undefined): void {
  if (!owner || titles().get(titleKey(owner, id)) === title) {
    return
  }

  titles().delete(titleKey(owner, id))

  if (title) {
    titles().set(titleKey(owner, id), title)
  }

  writeJson(
    STORAGE_KEY,
    [...titles()].slice(-LIMIT).map(([key, text]) => [key, { text }])
  )
}
