import { SURFACE_DRAFT_PREFIX } from '@/store/composer'

import type { ComposerTarget } from './focus'

/** The durable key of a surface's composer: its draft, queue and pending reply are filed under it, and
 *  `host.composer` addresses it by this key. Never read as a session id. */
export const surfaceComposerKey = (name: string): string => `${SURFACE_DRAFT_PREFIX}${name}`

// The address `host.composer` resolves a non-primary key to.
export const surfaceTarget = (surfaceKey: string): ComposerTarget => `tile:${surfaceKey}`

/** What marks the element around a `SurfaceChatBar` as its chat surface: the composer measures itself
 *  onto it, a click inside makes its composer the active one, and drops on it land in that composer. */
export const chatSurfaceProps = (surfaceId: string, surfaceKey: string) => ({
  'data-chat-surface': '',
  'data-composer-surface-id': surfaceId,
  'data-composer-target': surfaceTarget(surfaceKey)
})
