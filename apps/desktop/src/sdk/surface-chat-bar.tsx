import { lazy, Suspense } from 'react'

import type { SurfaceChatBarProps } from '@/app/chat/composer/surface-chat-bar'

// Loaded as it first draws: the composer reaches the chat's sidebar, whose bundled plugins import this
// SDK as they load, so a static import here would hand them a half-loaded SDK.
const ChatBarOnSurface = lazy(async () => ({
  default: (await import('@/app/chat/composer/surface-chat-bar')).SurfaceChatBar
}))

/** The chat's composer on a surface of a plugin's own (a group room). */
export function SurfaceChatBar(props: SurfaceChatBarProps) {
  return (
    <Suspense>
      <ChatBarOnSurface {...props} />
    </Suspense>
  )
}
