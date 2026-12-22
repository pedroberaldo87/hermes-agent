import {
  atom,
  Button,
  type ChatMessage,
  type ComposerAttachment,
  createComposerAttachmentScope,
  LruCache,
  randomUuid,
  type ReplyTarget
} from '@hermes/plugin-sdk'
import { useEffect, useMemo, useRef, useState } from 'react'

import { type CanonicalGroupAttachment, uploadCanonicalGroupFile } from './canonical-group-attachments'
import type { CanonicalGroupEvent } from './canonical-group-history'
import { useCanonicalGroupLabels } from './canonical-group-labels'
import type { CanonicalGroupBinding, CanonicalRoomMember } from './canonical-groups'

type Uploaded = { error: string } | { file: CanonicalGroupAttachment }

// A chip outlives this view (the composer keeps it with the draft while the room's tab is closed), so
// what its upload answered is kept per chip, not per mount.
const uploads = new LruCache<string, Promise<Uploaded>>(256)
const uploaded = new LruCache<string, Uploaded>(256)

const chipFor = (id: string, name: string, mime: string): ComposerAttachment => ({
  id, kind: mime.startsWith('image/') ? 'image' : 'file', label: name, mime
})

/** The room's files as the composer's own attachment chips: each uploads to the room's gateway as it is
 *  added, and Send turns the chips into the manifests `groups.send` takes. */
export function useRoomFiles(binding: CanonicalGroupBinding, offered: boolean) {
  const labels = useCanonicalGroupLabels()
  const [scope] = useState(() => createComposerAttachmentScope())
  const picker = useRef<HTMLInputElement>(null)
  // One upload at a time, in the order the files were added.
  const last = useRef<Promise<unknown>>(Promise.resolve())

  // Settles the chips whose upload has answered, including those a reopened draft brought back.
  const settleChips = () => {
    for (const chip of scope.$attachments.get()) {
      const answer = chip.uploadState === 'uploading' ? uploaded.get(chip.id) : undefined

      if (answer) {
        scope.update({ ...chip, detail: 'error' in answer ? answer.error : undefined, uploadState: 'error' in answer ? 'error' : undefined })
      }
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps -- reads only the scope, fixed for this mount
  useEffect(() => scope.$attachments.subscribe(settleChips), [scope])

  const add = (files: File[]): boolean => {
    if (!offered || !files.length) {return false}

    for (const file of files) {
      const id = `room-file:${randomUuid()}`

      const upload = last.current.then(() => uploadCanonicalGroupFile(binding, file, labels.uploadFailed)).then(
        (result): Uploaded => ({ file: result }),
        (error): Uploaded => ({ error: error instanceof Error ? error.message : String(error) })
      ).then(answer => {
        uploaded.set(id, answer)
        settleChips()

        return answer
      })

      last.current = upload
      uploads.set(id, upload)
      scope.add({ ...chipFor(id, file.name, file.type), uploadState: 'uploading' })
    }

    return true
  }

  /** The chips' manifests once every upload has answered, or the first one that failed. */
  const manifests = async (chips: readonly ComposerAttachment[]): Promise<{ error: string } | { files: CanonicalGroupAttachment[] }> => {
    const files: CanonicalGroupAttachment[] = []

    for (const chip of chips) {
      const answer = await uploads.get(chip.id)

      if (!answer || 'error' in answer) {return { error: `${labels.uploadFailed}: ${answer?.error ?? chip.label}` }}
      files.push(answer.file)
    }

    return { files }
  }

  /** Files already in the room's store (a send handed back for editing) as chips again. */
  const restore = (files: readonly CanonicalGroupAttachment[]) => {
    for (const file of files) {
      const id = `room-file:${file.attachment_id ?? randomUuid()}`
      uploads.set(id, Promise.resolve({ file }))
      scope.add(chipFor(id, file.name, file.mime))
    }
  }

  const input = offered && <input hidden multiple onChange={event => {
    // Snapshot before clearing the input: resetting `value` empties the live FileList.
    const files = Array.from(event.target.files ?? [])
    event.currentTarget.value = ''
    add(files)
  }} ref={picker} type="file" />

  return { add, input, manifests, pick: offered ? () => picker.current?.click() : undefined, restore, scope }
}

/** The room's log as the composer reads a chat: what the user sent (arrow-up recall) and what was
 *  answered (read aloud, voice). */
export function useRoomMessages(events: CanonicalGroupEvent[]) {
  const [$messages] = useState(() => atom<ChatMessage[]>([]))

  useEffect(() => {
    $messages.set(events.flatMap((event): ChatMessage[] => {
      const text = event.kind === 'message.user' || event.kind === 'message.member' ? event.payload.text || event.payload.content : ''

      return text ? [{
        id: event.event_id ?? `room-event-${event.seq}`,
        parts: [{ type: 'text', text }],
        role: event.actor?.kind === 'member' ? 'assistant' : 'user'
      }] : []
    }))
  }, [$messages, events])

  return $messages
}

/** `@` in a room completes everyone or one member, by the handle the room's router reads. */
export function useRoomMentions(members: readonly CanonicalRoomMember[]) {
  const { everyoneMeta } = useCanonicalGroupLabels()

  return useMemo(() => ({
    provide: (query: string) => {
      const typed = query.toLowerCase()

      return [
        ...['everyone', 'all'].map(handle => ({ handle, names: [handle], meta: everyoneMeta })),
        ...members.map(({ display_name: name, handle }) => ({ handle, names: [handle, name ?? ''], meta: name || undefined }))
      ]
        .filter(({ names }) => names.some(name => name.toLowerCase().startsWith(typed)))
        .map(({ handle, meta }) => ({ display: `@${handle}`, insert: `@${handle}`, meta }))
    }
  }), [everyoneMeta, members])
}

const THREAD_ID = 'room-thread:'

/** A quoted room message for the composer's reply bar. It carries the thread the answer continues. */
export const roomReplyTarget = (author: string, text: string, thread: string | undefined, fromMember: boolean): ReplyTarget => ({
  author: fromMember ? 'assistant' : 'user',
  authorName: author || undefined,
  excerpt: text.split('\n').map(line => line.trim()).find(Boolean) ?? '',
  messageId: `${THREAD_ID}${thread ?? ''}`
})

export const roomReplyThread = (reply: ReplyTarget | undefined): string | undefined =>
  reply?.messageId.startsWith(THREAD_ID) ? reply.messageId.slice(THREAD_ID.length) || undefined : undefined

/** A Send that may or may not be in the room: its words, and Retry. */
export function RoomPendingSend({ blocked, labels, onRetry, restored, words }: {
  blocked: readonly boolean[]
  labels: Pick<ReturnType<typeof useCanonicalGroupLabels>, 'restoredPendingSend' | 'retry'>
  onRetry: () => void
  restored: boolean
  words: { text: string; attachments: readonly CanonicalGroupAttachment[] }
}) {
  return <div className="flex flex-wrap items-center gap-2 text-xs text-(--ui-text-secondary)" data-room-pending-send="" role="status">
    <span className="min-w-0 flex-1">
      {restored && <span className="block text-[0.6875rem] text-(--ui-text-tertiary)">{labels.restoredPendingSend}</span>}
      <span className="block truncate">{words.text || words.attachments.map(file => file.name).join(', ')}</span>
    </span>
    <Button disabled={blocked.some(Boolean)} onClick={onRetry} size="sm">{labels.retry}</Button>
  </div>
}
