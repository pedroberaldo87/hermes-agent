import type { ReadableAtom } from 'nanostores'

import type { ComposerAttachment } from '@/store/composer'
import { endBrowseIfEdited, isBrowsingHistory, noteRecalledDraft } from '@/store/composer-input-history'

import { liveComposerDraft } from './composer-utils'

export function canBrowseSentHistory(
  sessionLoading: boolean,
  currentDraft: string,
  sessionId: null | string | undefined
): boolean {
  return !sessionLoading && (!currentDraft.trim() || isBrowsingHistory(sessionId))
}

export function canBrowseForwardHistory(
  sessionLoading: boolean,
  currentDraft: string,
  sessionId: null | string | undefined
): boolean {
  // ArrowDown must not replace an edited recall either.
  endBrowseIfEdited(sessionId, currentDraft)

  return !sessionLoading && isBrowsingHistory(sessionId)
}

/** Paint a recalled entry and remember how the composer spells it back. */
export function loadRecalled(
  sessionId: null | string | undefined,
  editor: HTMLElement | null,
  text: string,
  $attachments: ReadableAtom<ComposerAttachment[]>,
  load: (text: string, attachments: ComposerAttachment[]) => void
) {
  load(text, $attachments.get())
  noteRecalledDraft(sessionId, liveComposerDraft(editor, text))
}
