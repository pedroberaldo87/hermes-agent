import { AssistantRuntimeProvider, type ThreadMessageLike, useExternalStoreRuntime } from '@assistant-ui/react'
import { atom, computed, type ReadableAtom } from 'nanostores'
import { useMemo } from 'react'

import type { ChatMessage } from '@/lib/chat-messages'
import type { ComposerAttachmentScope } from '@/store/composer'

import { type SessionView, SessionViewProvider } from '../session-view'
import { lastVisibleMessageIsUser } from '../thread-loading'

import type { ComposerAtCompletionSource } from './contrib'
import { FloatingComposerSurface } from './floating-surface'
import { type ComposerScope, ComposerScopeProvider, ComposerSurfaceProvider } from './scope'
import { surfaceTarget } from './surface-address'
import { transcribeVoiceClip } from './transcribe-voice-clip'
import type { ChatBarProps, ChatBarState } from './types'

import { ChatBar } from './index'

const NO_THREAD: ThreadMessageLike[] = []
const $off = atom(false)
const $none = atom<null>(null)
const $blank = atom('')

// One conversation has one model; a surface with several agents has none to show.
const STATE: ChatBarState = {
  model: { canSwitch: false, model: '', provider: '' },
  tools: { enabled: true, label: '' },
  voice: { active: false, enabled: true }
}

export interface SurfaceChatBarProps extends Omit<
  ChatBarProps,
  | 'focusKey'
  | 'freshDraftKey'
  | 'gateway'
  | 'hideModelPill'
  | 'onTranscribeAudio'
  | 'profile'
  | 'queueSessionKey'
  | 'sessionId'
  | 'state'
> {
  /** The surface waits on the user (an approval), which then owns Escape. */
  $awaitingInput?: ReadableAtom<boolean>
  $messages: ReadableAtom<ChatMessage[]>
  /** What `@` completes here. */
  atSource?: ComposerAtCompletionSource
  attachments: ComposerAttachmentScope
  /** Whose machine and profile dictation and voice run on. */
  owner: { connectionId: string; profile: string }
  /** The id given to `chatSurfaceProps` on the element around it. */
  surfaceId: string
  /** From `surfaceComposerKey`. */
  surfaceKey: string
}

/**
 * The chat's own `ChatBar` on a surface that is not one session (a group room). It supplies the
 * three contexts a chat view would: a session view with no session behind it, a composer scope of
 * its own (draft, attachments, focus key), and the text runtime. Everything else is `ChatBar`.
 */
export function SurfaceChatBar({ $awaitingInput = $off, $messages, atSource, attachments, owner, surfaceId, surfaceKey, ...bar }: SurfaceChatBarProps) {
  const { connectionId, profile } = owner

  const view = useMemo<SessionView>(
    () => ({
      kind: 'tile',
      $awaitingResponse: $off,
      $busy: $off,
      $cwd: $blank,
      $fast: $off,
      $lastVisibleIsUser: computed($messages, lastVisibleMessageIsUser),
      $messages,
      $messagesEmpty: computed($messages, messages => messages.length === 0),
      $model: $blank,
      $provider: $blank,
      $reasoningEffort: $blank,
      $reasoningEffortPending: $off,
      $reasoningEffortWire: $blank,
      $runtimeId: $none,
      $storedId: $none,
      $transcriptStoredId: $none,
      $turnStartedAt: $none
    }),
    [$messages]
  )

  const scope = useMemo<ComposerScope>(
    () => ({
      $awaitingInput,
      $messages,
      atSource,
      attachments,
      connectionId,
      profile,
      sessionKey: surfaceKey,
      target: surfaceTarget(surfaceKey),
      ownDelivery: true
    }),
    [$awaitingInput, $messages, atSource, attachments, connectionId, profile, surfaceKey]
  )

  const runtime = useExternalStoreRuntime({
    convertMessage: (message: ThreadMessageLike) => message,
    isRunning: false,
    messages: NO_THREAD,
    // ChatBar submits through `onSubmit`, as in a chat.
    onNew: async () => {}
  })

  return (
    <SessionViewProvider value={view}>
      <ComposerScopeProvider value={scope}>
        <ComposerSurfaceProvider value={surfaceId}>
          <AssistantRuntimeProvider runtime={runtime}>
            {/* As in a chat: a click in the surface makes this the composer Escape, focus and dictation go to. */}
            <FloatingComposerSurface>
              <ChatBar
                {...bar}
                gateway={null}
                hideModelPill
                onTranscribeAudio={transcribeVoiceClip}
                profile={profile}
                queueSessionKey={surfaceKey}
                sessionId={null}
                state={STATE}
              />
            </FloatingComposerSurface>
          </AssistantRuntimeProvider>
        </ComposerSurfaceProvider>
      </ComposerScopeProvider>
    </SessionViewProvider>
  )
}
