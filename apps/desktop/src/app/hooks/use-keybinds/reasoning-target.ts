import { tileOwnerRoute } from '@/app/chat/session-tile-owner'
import { cachedDeclaredEffortLevels } from '@/lib/model-options'
import { $activeConnectionId } from '@/store/connections'
import { $activeGatewayProfile } from '@/store/profile'
import {
  $activeSessionId,
  $cronSessions,
  $currentModel,
  $currentProvider,
  $currentReasoningEffort,
  $messagingSessions,
  $selectedStoredSessionId,
  $sessions,
  setCurrentReasoningEffort
} from '@/store/session'
import { $focusedStoredSessionId } from '@/store/session-focus'
import { $focusedRuntimeId, $sessionStates, $sessionTiles, sessionTileDelegate } from '@/store/session-states'

export interface ReasoningTarget {
  effort: string
  isPrimary: boolean
  levels: ReturnType<typeof cachedDeclaredEffortLevels>
  sessionId: null | string
  wire: string
  write: (effort: string, wire: string) => void
}

function primaryTarget(): ReasoningTarget {
  const sessionId = $activeSessionId.get()

  return {
    effort: $currentReasoningEffort.get(),
    isPrimary: true,
    // The same owner key the composer's reasoning menu reads (surfaces.tsx), never another profile's catalog.
    levels: cachedDeclaredEffortLevels(
      { ownerConnectionId: $activeConnectionId.get(), profile: $activeGatewayProfile.get(), sessionId },
      $currentProvider.get(),
      $currentModel.get()
    ),
    sessionId,
    wire: '',
    // The composer atoms follow whichever chat is primary now: a late reply for one
    // the user has since left must not paint the newly opened chat.
    write: effort => {
      if ($activeSessionId.get() === sessionId) {
        setCurrentReasoningEffort(effort)
      }
    }
  }
}

// A tile reads and writes its own session slice; the primary's composer atoms
// belong to the primary chat alone.
function tileTarget(focused: string): null | ReasoningTarget {
  const sessionId = $focusedRuntimeId.get()
  const state = sessionId ? $sessionStates.get()[sessionId] : undefined

  // A tile that is still binding has no session to step, and must not fall
  // through to the primary chat or its draft.
  if (!sessionId || !state) {
    return null
  }

  // Resolved as the tile's composer resolves it: its saved route, else the session row's owner.
  const rows = [...$sessions.get(), ...$cronSessions.get(), ...$messagingSessions.get()]
  const route = tileOwnerRoute($sessionTiles.get(), rows, focused)

  return {
    effort: state.reasoningEffort,
    isPrimary: false,
    levels: cachedDeclaredEffortLevels(
      {
        ownerConnectionId: route?.connectionId,
        profile: route?.targetProfile || route?.profile || $activeGatewayProfile.get(),
        sessionId
      },
      state.provider,
      state.model
    ),
    sessionId,
    wire: state.reasoningEffortWire ?? '',
    write: (effort, wire) => {
      sessionTileDelegate()?.updateSession(sessionId, previous => ({
        ...previous,
        reasoningEffort: effort,
        reasoningEffortWire: wire
      }))
    }
  }
}

/** The chat a reasoning shortcut steps: the focused tile, else the primary chat or its draft. */
export function reasoningTarget(): null | ReasoningTarget {
  const focused = $focusedStoredSessionId.get()

  return focused && focused !== $selectedStoredSessionId.get() ? tileTarget(focused) : primaryTarget()
}
