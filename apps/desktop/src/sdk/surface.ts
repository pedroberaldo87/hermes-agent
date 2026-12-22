// A plugin surface that is not one session (a group room) and writes with the chat's own composer.

/** The chat's own composer for such a surface: the same `ChatBar`, with the draft, attachments and `@`
 *  source of that surface. */
export { SurfaceChatBar } from './surface-chat-bar'
export { chatSurfaceProps, surfaceComposerKey } from '@/app/chat/composer/surface-address'
export type { SurfaceChatBarProps } from '@/app/chat/composer/surface-chat-bar'
export type { ChatMessage } from '@/lib/chat-messages'
/** The composer's own state for that surface: its attachment chips and its pending quote. */
export {
  clearSessionDraft as clearSurfaceDraft,
  type ComposerAttachment,
  type ComposerAttachmentScope,
  createComposerAttachmentScope
} from '@/store/composer'
export { $replyTargets, clearReplyTarget, type ReplyTarget, setReplyTarget } from '@/store/reply-target'
