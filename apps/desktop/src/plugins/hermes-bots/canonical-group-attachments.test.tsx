import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { expectDownloaded, observeDownloads } from './canonical-download-test-utils'

const request = vi.hoisted(() => vi.fn())
vi.mock('@hermes/plugin-sdk', async () => {
  const { captureGroupRequests } = await import('./canonical-group-contract-test-utils')

  return {
    ...await (await import('./group-test-utils')).pluginSdkMock({}),
    randomUuid: (await import('@hermes/shared')).randomUuid,
    host: { requestProfile: captureGroupRequests(request).request },
    Button: (props: ComponentProps<'button'>) => <button {...props} />
  }
})
vi.mock('./canonical-group-labels', () => ({
  useCanonicalGroupLabels: () => ({ attachFiles: 'Attach files', download: 'Download',
    removeAttachment: 'Remove', uploadFailed: 'Attachment failed' })
}))

import { CanonicalGroupAttachments, uploadCanonicalGroupFile } from './canonical-group-attachments'
import { useRoomFiles } from './canonical-group-composer'

const binding = { connectionId: 'remote-owner', profile: 'reviewer', roomId: 'room' }
const originalDesktop = window.hermesDesktop
afterEach(() => { cleanup(); request.mockReset(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.hermesDesktop = originalDesktop })

it.each([32, 1_048_576])('uploads all %i bytes using the canonical owner method', async size => {
  const bytes = Uint8Array.from({ length: size }, (_, index) => index % 256)
  const file = new File([bytes], 'report.bin', { type: 'application/octet-stream' })
  // jsdom lacks Blob.arrayBuffer; preserve its real FileReader implementation.
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer })
  const uploaded = { attachment_id: 'file-one', kind: 'file', name: file.name, mime: file.type, size }
  request.mockImplementation(async (route, method, params) => {
    expect(route).toMatchObject({ connectionId: binding.connectionId, targetProfile: binding.profile })

    if (method !== 'groups.attachment.upload') {throw new Error('Unknown gateway method')}
    expect(params).toMatchObject({ profile: binding.profile, room_id: binding.roomId, name: file.name })
    const decoded = Uint8Array.from(atob(params.data_base64), value => value.charCodeAt(0))
    expect(Buffer.from(decoded).equals(Buffer.from(bytes))).toBe(true)

    return { ...uploaded, sha256: 'receipt-digest', state: 'uploaded', created_at: 123,
      idempotent: false, room_id: binding.roomId, authority: { gateway_id: 'owner', epoch: 1 } }
  })
  await expect(uploadCanonicalGroupFile(binding, file, 'Attachment failed')).resolves.toEqual(uploaded)
  expect(request).toHaveBeenCalledTimes(1)
})

it('downloads only the selected committed attachment from its captured owner', async () => {
  const attachment = { attachment_id: 'file-one', event_id: 'event-one', kind: 'file', name: 'report.bin', mime: 'application/octet-stream' }
  const save = vi.fn().mockResolvedValue(undefined)
  const observed = observeDownloads()
  window.hermesDesktop = { saveImageBuffer: save } as unknown as typeof window.hermesDesktop
  request.mockImplementation(async (route, method, params) => {
    expect(route).toMatchObject({ connectionId: binding.connectionId, targetProfile: binding.profile })

    if (method !== 'groups.attachment.download') {throw new Error('Unknown gateway method')}
    expect(params).toEqual({ profile: binding.profile, room_id: binding.roomId,
      event_id: attachment.event_id, attachment_id: attachment.attachment_id })

    return { ...attachment, data_base64: 'AAEC/w==' }
  })
  render(<CanonicalGroupAttachments attachments={[attachment]} binding={binding} disabled={false} />)
  fireEvent.click(screen.getByRole('button', { name: 'Download' }))
  await waitFor(() => expect(observed.downloads).toHaveLength(1))
  await expectDownloaded(observed, new Uint8Array([0, 1, 2, 255]), attachment.name, attachment.mime)
  expect(save).not.toHaveBeenCalled()
  expect(request).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
})

it('lets the room attach several files from one picker without dropping the first', async () => {
  const first = new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' })
  const second = new File([new Uint8Array([4, 5, 6])], 'report.pdf', { type: 'application/pdf' })
  const uploaded = [
    { attachment_id: 'photo-one', kind: 'image', name: first.name, mime: first.type, size: 3 },
    { attachment_id: 'report-two', kind: 'pdf', name: second.name, mime: second.type, size: 3 }
  ]

  request.mockImplementation(async (_route, method, params) => {
    if (method !== 'groups.attachment.upload') {throw new Error('Unknown gateway method')}

    const match = uploaded.find(item => item.name === params.name)!

    return { ...match }
  })

  let files!: ReturnType<typeof useRoomFiles>

  function Picker() {
    files = useRoomFiles(binding, true)

    return <>{files.input}</>
  }

  const view = render(<Picker />)
  const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!

  expect(input.multiple).toBe(true)

  fireEvent.change(input, { target: { files: [first, second] } })

  const chips = files.scope.$attachments.get()
  expect(chips.map(chip => [chip.label, chip.kind, chip.uploadState])).toEqual([['photo.png', 'image', 'uploading'], ['report.pdf', 'file', 'uploading']])
  await expect(files.manifests(chips)).resolves.toEqual({ files: uploaded })
  expect(files.scope.$attachments.get().every(chip => !chip.uploadState)).toBe(true)
  expect(request).toHaveBeenCalledTimes(2)
})

it('keeps a failed upload on its chip and refuses to send without the file', async () => {
  request.mockRejectedValue(new Error('disk full'))
  let files!: ReturnType<typeof useRoomFiles>

  function Picker() {
    files = useRoomFiles(binding, true)

    return null
  }

  render(<Picker />)
  expect(files.add([new File(['x'], 'notes.txt', { type: 'text/plain' })])).toBe(true)
  await expect(files.manifests(files.scope.$attachments.get())).resolves.toEqual({ error: 'Attachment failed: disk full' })
  expect(files.scope.$attachments.get()[0]).toMatchObject({ detail: 'disk full', uploadState: 'error' })
})
