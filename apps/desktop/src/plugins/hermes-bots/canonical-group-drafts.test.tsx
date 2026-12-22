import { useStore } from '@nanostores/react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn())
vi.mock('@hermes/plugin-sdk', async () => {
  const { pluginSdkMock, createGroupGateway } = await import('./group-test-utils')
  const gateway = createGroupGateway()
  const { en } = await import('@/i18n/en')
  const { CANONICAL_GROUP_LOCALES } = await import('./canonical-group-locales')
  const { ConfirmDialog } = await import('@/components/ui/confirm-dialog')
  const { captureGroupRequests } = await import('./canonical-group-contract-test-utils')

  return {
    ...(await pluginSdkMock(gateway.host)),
    atom,
    useValue: useStore,
    ConfirmDialog,
    useI18n: () => ({ t: en }),
    usePluginI18n: () => (key: string) =>
      CANONICAL_GROUP_LOCALES.en[key.replace('canonical.', '') as keyof typeof CANONICAL_GROUP_LOCALES.en] ?? key,
    Button: (p: ComponentProps<'button'>) => <button {...p} />,
    Input: (p: ComponentProps<'input'>) => <input {...p} />,
    RowButton: (p: ComponentProps<'button'>) => <button type="button" {...p} />,
    host: { ...gateway.host, requestProfile: captureGroupRequests(request).request }
  }
})

import { forgetCanonicalGroup } from './canonical-group-registry'
import { attemptCanonicalGroupSend, prepareCanonicalGroupSend, readCanonicalGroupSend, retireCanonicalGroupSend, withdrawCanonicalGroupSend } from './canonical-group-send'
import { CanonicalGroupWorkspace } from './canonical-group-workspace'
import { roomBox, roomPending, roomSend as pressSend, roomType } from './room-composer-test-utils'

const originalDesktop = window.hermesDesktop
beforeEach(() => {
  Object.defineProperty(window, 'hermesDesktop', { configurable: true, writable: true, value: undefined })
})
afterEach(() => {
  cleanup()
  request.mockReset()
  localStorage.clear()
  window.hermesDesktop = originalDesktop
})

function mockRoom(roomId: string, events: unknown[] = []) {
  const uploaded = { attachment_id: 'att-1', kind: 'file', name: 'notes.txt', mime: 'text/plain', size: 4 }
  request.mockImplementation(async (_route, method, params) => {
    if (method === 'groups.state') {
      return {
        room: {
          name: 'Room',
          members: [{ member_id: 'm1', profile: 'ada', handle: 'ada', display_name: 'Ada' }]
        },
        driver_status: {}
      }
    }

    if (method === 'groups.log') {
      return { events: params.room_id === roomId ? events : [] }
    }

    if (method === 'groups.attachment.upload') {
      return uploaded
    }

    return method === 'groups.send' ? { client_event_id: params.event_id, accepted: true } : {}
  })
}

it('preserves unsent draft text, attachments, and reply across switching to another chat and back', async () => {
  const roomA = { connectionId: 'local', profile: 'team', roomId: 'draft-switch-a', roomName: 'Room A' }
  const roomB = { connectionId: 'local', profile: 'team', roomId: 'draft-switch-b', roomName: 'Room B' }

  mockRoom(roomA.roomId, [
    {
      seq: 1,
      room_id: roomA.roomId,
      event_id: 'ev-1',
      kind: 'message.member',
      actor: { kind: 'member', id: 'm1' },
      payload: { text: 'Previous update', thread_id: 'thread-1' }
    }
  ])

  const view = render(<CanonicalGroupWorkspace binding={roomA} />)
  await waitFor(() => expect(roomBox().disabled).toBe(false))

  fireEvent.click(await screen.findByRole('button', { name: 'Reply to Ada' }))
  fireEvent.change(view.container.querySelector('input[type=file]')!, {
    target: { files: [new File(['note'], 'notes.txt', { type: 'text/plain' })] }
  })
  await screen.findByText('notes.txt')
  await roomType('@ada finish this later')

  // Switch away to another chat (unmounts Room A composer), then switch back.
  view.rerender(<CanonicalGroupWorkspace binding={roomB} />)
  await waitFor(() => expect(roomBox().disabled).toBe(false))
  expect(roomBox().value).toBe('')
  expect(screen.queryByText('notes.txt')).toBeNull()

  view.rerender(<CanonicalGroupWorkspace binding={roomA} />)
  await waitFor(() => expect(roomBox().disabled).toBe(false))
  expect(roomBox().value).toBe('@ada finish this later')
  expect(screen.getByText('notes.txt')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Cancel reply' })).toBeTruthy()
})

it('clears the saved draft after sending and after the room is forgotten', async () => {
  let resolveSend!: () => void
  request.mockImplementation(async (_route, method, params) => {
    if (method === 'groups.state') {
      return { room: { name: 'Room' }, driver_status: {} }
    }

    if (method === 'groups.log') {
      return { events: [] }
    }

    if (method === 'groups.send') {
      return new Promise(resolve => {
        resolveSend = () => resolve({ client_event_id: params.event_id, accepted: true })
      })
    }

    return {}
  })

  const roomSend = { connectionId: 'local', profile: 'team', roomId: 'draft-clear-send', roomName: 'Send Room' }
  const roomDisband = {
    connectionId: 'local',
    profile: 'team',
    roomId: 'draft-clear-disband',
    roomName: 'Disband Room'
  }

  const view = render(<CanonicalGroupWorkspace binding={roomSend} />)
  await waitFor(() => expect(roomBox().disabled).toBe(false))

  await roomType('In-flight send')
  await pressSend()
  await waitFor(() => expect(request.mock.calls.some(c => c[1] === 'groups.send')).toBe(true))

  // Switch away before groups.send settles, then confirm delivery while unmounted.
  view.rerender(<CanonicalGroupWorkspace binding={roomDisband} />)
  await waitFor(() => expect(roomBox().disabled).toBe(false))
  await act(async () => {
    resolveSend()
  })
  await waitFor(async () => expect(await readCanonicalGroupSend(roomSend)).toBeUndefined())

  // Also write a draft in roomDisband, then forget it as disbandCanonicalGroup does.
  await roomType('Temporary room draft')
  forgetCanonicalGroup(roomDisband)

  view.rerender(<CanonicalGroupWorkspace binding={roomSend} />)
  await waitFor(() => expect(roomBox().disabled).toBe(false))
  expect(roomBox().value).toBe('')

  view.rerender(<CanonicalGroupWorkspace binding={roomDisband} />)
  await waitFor(() => expect(roomBox().disabled).toBe(false))
  expect(roomBox().value).toBe('')
})

it('keeps edits made to words a refused send handed back', async () => {
  const room = { connectionId: 'local', profile: 'team', roomId: 'draft-handed-back', roomName: 'Room' }
  mockRoom(room.roomId)
  const entry = await prepareCanonicalGroupSend(room, { text: 'refused words' })
  await attemptCanonicalGroupSend(room, entry.params.event_id)
  await withdrawCanonicalGroupSend(room, entry.params.event_id)

  const view = render(<CanonicalGroupWorkspace binding={room} />)
  await waitFor(() => expect(roomBox().value).toBe('refused words'))
  await roomType('refused words, reworded')

  view.rerender(<CanonicalGroupWorkspace binding={{ ...room, roomId: 'draft-handed-back-other' }} />)
  view.rerender(<CanonicalGroupWorkspace binding={room} />)
  await waitFor(() => expect(roomBox().disabled).toBe(false))
  expect(roomBox().value).toBe('refused words, reworded')
})

it('never offers a message again once another window finished sending it', async () => {
  const room = { connectionId: 'local', profile: 'team', roomId: 'draft-settled-elsewhere', roomName: 'Room' }
  const other = { ...room, roomId: 'draft-settled-elsewhere-other' }
  mockRoom(room.roomId)
  const file = { attachment_id: 'att-9', kind: 'file', name: 'plan.txt', mime: 'text/plain' }
  const ready = () => waitFor(() => expect(roomBox().disabled).toBe(false))

  // Typed here first; then another window leaves an unconfirmed Send. Local divergence: its words show above
  // the composer with their Retry, and the composer keeps what was typed here.
  const view = render(<CanonicalGroupWorkspace binding={room} />)
  await ready()
  await roomType('my own idea')
  view.rerender(<CanonicalGroupWorkspace binding={other} />)
  const entry = await prepareCanonicalGroupSend(room, { text: 'sent already', attachments: [file] })
  await attemptCanonicalGroupSend(room, entry.params.event_id)
  view.rerender(<CanonicalGroupWorkspace binding={room} />)
  await waitFor(() => expect(roomPending()).toContain('sent already'))
  expect(roomBox().value).toBe('my own idea')

  // The other window's Retry is confirmed while this one shows another chat.
  view.rerender(<CanonicalGroupWorkspace binding={other} />)
  await retireCanonicalGroupSend(room, entry.params.event_id)
  view.rerender(<CanonicalGroupWorkspace binding={room} />)
  await ready()
  expect(roomPending()).toBeNull()
  expect(roomBox().value).toBe('my own idea')
  expect(screen.queryByText('plan.txt')).toBeNull()
})
