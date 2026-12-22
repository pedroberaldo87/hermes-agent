import { Button, Codicon, randomUuid, Tip } from '@hermes/plugin-sdk'
import { useLayoutEffect, useRef, useState } from 'react'

import { downloadCanonicalAttachment } from './canonical-attachment-download'
import { useCanonicalGroupLabels } from './canonical-group-labels'
import { type CanonicalGroupBinding, canonicalGroupRequest } from './canonical-groups'

export interface CanonicalGroupAttachment { attachment_id?: string; event_id?: string; kind: string; name: string; mime: string; size?: number }
type Attachment = CanonicalGroupAttachment
interface DownloadedAttachment extends Attachment { data_base64: string }

export async function fetchCanonicalGroupAttachment(binding: CanonicalGroupBinding, eventId: string, attachmentId: string) {
  const result = await canonicalGroupRequest<DownloadedAttachment>(binding, 'groups.attachment.download', {
    room_id: binding.roomId, event_id: eventId, attachment_id: attachmentId
  })

  return { name: result.name, mime: result.mime, bytes: Uint8Array.from(atob(result.data_base64), char => char.charCodeAt(0)) }
}

function kindFor(file: File): string {
  if (file.type.startsWith('image/')) {return 'image'}

  if (file.type === 'application/pdf') {return 'pdf'}

  return 'file'
}

/** Upload one file to the room's store. Its receipt includes storage metadata; Send accepts only the manifest. */
export async function uploadCanonicalGroupFile(binding: CanonicalGroupBinding, file: File, failed: string): Promise<Attachment> {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1])
    reader.onerror = () => reject(reader.error ?? new Error(failed))
    reader.readAsDataURL(file)
  })

  const { attachment_id, kind, name, mime, size } = await canonicalGroupRequest<Attachment>(binding, 'groups.attachment.upload', {
    room_id: binding.roomId, upload_id: randomUuid(), kind: kindFor(file), name: file.name,
    mime: file.type || 'application/octet-stream', data_base64: data
  })

  return { attachment_id, kind, name, mime, size }
}

/** A message's files, each with its download. */
export function CanonicalGroupAttachments({ binding, attachments, disabled, downloads = true }: {
  binding: CanonicalGroupBinding
  attachments: Attachment[]
  disabled: boolean
  /** Whether the room's gateway lists groups.attachment.download. */
  downloads?: boolean
}) {
  const labels = useCanonicalGroupLabels()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lifetime = useRef<AbortController | null>(null)

  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller

    if (disabled) {controller.abort()}
    setBusy(false)

    return () => controller.abort()
  }, [binding.connectionId, binding.profile, binding.roomId, disabled])

  async function download(attachment: Attachment) {
    const signal = lifetime.current?.signal

    if (!signal || signal.aborted || !attachment.attachment_id || !attachment.event_id) {return}
    setBusy(true); setError('')

    try {
      const result = await fetchCanonicalGroupAttachment(binding, attachment.event_id, attachment.attachment_id)

      if (signal.aborted) {return}
      downloadCanonicalAttachment(result.bytes, result.name, result.mime, signal)
    } catch (e) { if (!signal.aborted) {setError(e instanceof Error ? e.message : String(e))} }
    finally { if (!signal.aborted) {setBusy(false)} }
  }

  if (!attachments.length && !error) {return null}

  return <div className="mt-1 flex flex-wrap items-center gap-1.5">
    {attachments.map(a => <span className="inline-flex min-w-0 items-center gap-1 rounded-md border border-(--ui-stroke-tertiary) py-0.5 pl-1.5 pr-0.5 text-[0.6875rem] text-(--ui-text-secondary)" key={a.attachment_id ?? a.name}>
      <Codicon className="shrink-0 text-(--ui-text-tertiary)" name={a.kind === 'image' ? 'file-media' : a.kind === 'pdf' ? 'file-pdf' : 'file'} />
      <span className="max-w-48 truncate">{a.name}</span>
      <Tip label={labels.download}>
        <Button aria-label={labels.download} disabled={disabled || busy || !downloads} onClick={() => void download(a)} size="icon-xs" type="button" variant="ghost"><Codicon name="cloud-download" /></Button>
      </Tip>
    </span>)}
    {error && <span className="text-[0.6875rem] text-destructive" role="alert">{labels.uploadFailed}: {error}</span>}
  </div>
}
