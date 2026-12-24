import { useStore } from '@nanostores/react'
import { computed } from 'nanostores'
import { type FC, useEffect, useMemo } from 'react'

import { useSessionView } from '@/app/chat/session-view'
import { isPreviewableTarget, toolPreviewOutcome } from '@/components/assistant-ui/tool/fallback-model'
import type { ChatMessage } from '@/lib/chat-messages'
import { restorePreviewArtifacts } from '@/store/preview-status'

type Part = Parameters<typeof toolPreviewOutcome>[0]

/** `desktop_preview`, called directly or through the `tool_call` bridge. */
function opensPreview(part: { args?: unknown; toolName: string }): boolean {
  const args = (part.args ?? {}) as { calls?: { name?: string }[]; name?: string }
  const call = Array.isArray(args.calls) ? args.calls[0] : args

  return part.toolName === 'desktop_preview' || (part.toolName === 'tool_call' && call?.name === 'desktop_preview')
}

/** The transcript's successfully opened targets, one per line, the latest open last. */
function previewTargets(messages: ChatMessage[]): string {
  const targets = new Set<string>()

  for (const message of messages) {
    if (message.hidden) {
      continue
    }

    for (const part of message.parts) {
      if (part.type !== 'tool-call' || !opensPreview(part)) {
        continue
      }

      const { previewTarget, status } = toolPreviewOutcome(part as unknown as Part)

      if (status === 'success' && previewTarget && isPreviewableTarget(previewTarget)) {
        targets.delete(previewTarget)
        targets.add(previewTarget)
      }
    }
  }

  return [...targets].join('\n')
}

/**
 * Rebuilds the composer's preview chips from a loaded transcript. A tool row
 * records its own chip when it mounts, but a row inside folded work never does,
 * so after a restart a `desktop_preview` artifact had no way back. Read from the
 * messages, not the rows: older turns mount late or not at all.
 */
export const RestoredPreviewChips: FC = () => {
  const { $cwd, $messages, $runtimeId, $storedId } = useSessionView()
  // Subscribed: after a restart the transcript paints before the resume names its runtime session.
  const sessionId = useStore($runtimeId)
  const targets = useStore(useMemo(() => computed($messages, previewTargets), [$messages]))

  useEffect(() => {
    if (sessionId && targets) {
      restorePreviewArtifacts(sessionId, targets.split('\n'), $cwd.get() || '', $storedId.get() ?? sessionId)
    }
  }, [$cwd, $storedId, sessionId, targets])

  return null
}
