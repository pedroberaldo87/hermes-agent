// What the chat bar itself needs on another surface. The pure rules live in `surface-behavior`, which the
// composer's hooks import without the placeholder's dependencies.
import { useComposerPlaceholder } from './hooks/use-composer-placeholder'

export { hidesModelPill, isImeCandidateKey, turnHoldsSend } from './surface-behavior'

/** The chat's placeholder, unless the surface names its own and the composer is connected. */
export function useSurfacePlaceholder(
  restingPlaceholder: string | undefined,
  options: Parameters<typeof useComposerPlaceholder>[0]
) {
  const chat = useComposerPlaceholder(options)
  const own = restingPlaceholder && !options.disabled && !options.reconnecting

  return own ? { ...chat, placeholder: restingPlaceholder } : chat
}
