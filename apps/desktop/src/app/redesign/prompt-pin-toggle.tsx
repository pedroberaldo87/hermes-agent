import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Tip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'
import { $promptPinned, togglePromptPinned } from '@/store/prompt-pin'

/** The chat bar's pin: pressed while prompts pin to the top of the transcript. The name stays put and
 *  `aria-pressed` carries the state; the tooltip says what a click does. */
export function PromptPinToggle() {
  const { t } = useI18n()
  const pinned = useStore($promptPinned)

  return (
    <Tip label={pinned ? t.assistant.thread.unpinPrompts : t.assistant.thread.pinPrompts} placement="toolbar">
      <Button
        aria-label={t.assistant.thread.pinPrompts}
        aria-pressed={pinned}
        className="portal-chrome-button"
        data-slot="portal-prompt-pin-toggle"
        onClick={togglePromptPinned}
        onPointerDown={event => event.stopPropagation()}
        size="icon-titlebar"
        type="button"
        variant="ghost"
      >
        <Codicon name={pinned ? 'pinned' : 'pin'} />
      </Button>
    </Tip>
  )
}
