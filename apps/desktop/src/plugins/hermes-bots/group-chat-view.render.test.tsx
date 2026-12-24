import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import type * as GroupRounds from './group-rounds'
import { translateBots } from './i18n-test-helper'

// Room bodies go through the shell's message renderer (the 1:1 chat's code
// card + `MEDIA:` transform) when the SDK exports it. The stub records what the
// room handed it so the test asserts the wiring, not the renderer's output.
vi.mock('@hermes/plugin-sdk', async () => {
  const { pluginSdkMock, createGroupGateway } = await import('./group-test-utils')
  const base = await pluginSdkMock(createGroupGateway().host)

  const Button = ({ children, onClick, title }: { children?: ReactNode; onClick?: () => void; title?: string }) => (
    <button onClick={onClick} title={title}>
      {children}
    </button>
  )

  return {
    ...base,
    Button,
    RowButton: Button,
    cn: (...values: unknown[]) => values.filter(Boolean).join(' '),
    Codicon: () => null,
    CopyButton: () => null,
    ConfirmDialog: () => null,
    Dialog: () => null,
    DialogContent: () => null,
    DialogDescription: () => null,
    DialogFooter: () => null,
    DialogHeader: () => null,
    DialogTitle: () => null,
    Input: () => null,
    MessageTextContent: ({ media = true, text }: { media?: boolean; text: string }) => (
      <span data-media={String(media)} data-testid="message-text-content">
        {text}
      </span>
    ),
    ToggleRow: () => null,
    Tip: ({ children }: { children: ReactNode }) => children,
    relativeTime: () => 'now',
    useI18n: () => ({ t: { common: { cancel: 'Cancel', save: 'Save' } } }),
    usePluginI18n: () => translateBots
  }
})
const sendToGroupChat = vi.hoisted(() => vi.fn())
vi.mock('./group-rounds', async importOriginal => ({
  ...(await importOriginal<typeof GroupRounds>()),
  sendToGroupChat
}))
vi.mock('./avatar', () => ({ avatarColor: () => '#888', botAppearance: () => ({}), BotBadge: () => null }))
vi.mock('./group-chat-parts', () => ({
  GroupClarifyCard: () => null,
  GroupImageControls: () => null,
  GroupMentionInput: () => null
}))
afterEach(cleanup)

it('renders member replies through the shell message renderer, resolving media only for members on this gateway', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  const { $groupChats } = await import('./group-chat')
  const { GroupChatWorkspace } = await import('./group-chat-view')

  const log = [
    { id: 'u1', thread: 'a', from: { kind: 'user' as const, name: 'You' }, text: 'Show me', at: 1 },
    { id: 'm1', thread: 'a', from: { kind: 'member' as const, name: 'builder' }, text: 'MEDIA:/tmp/local.png', at: 2 },
    {
      id: 'm2',
      thread: 'a',
      from: { kind: 'member' as const, name: 'builder', source: 'mini' },
      text: 'MEDIA:/tmp/remote.png',
      at: 3
    }
  ]

  const members = [
    { name: 'builder' },
    { connectionId: 'mini', connectionLabel: 'mini', name: 'builder', remoteSource: true, sourceScoped: true }
  ] as never

  $groupChats.set({ Room: { log, watermarks: {}, sessions: {} } })
  const { getAllByTestId } = render(<GroupChatWorkspace group="Room" members={members} />)
  // The room paints once the async group-driver gate resolves to the legacy workspace.
  await waitFor(() => expect(getAllByTestId('message-text-content')).toHaveLength(3))
  const bodies = getAllByTestId('message-text-content').map(el => [el.textContent, el.dataset.media])

  expect(bodies).toEqual([
    ['Show me', 'true'],
    ['MEDIA:/tmp/local.png', 'true'],
    ['MEDIA:/tmp/remote.png', 'false']
  ])
})

it('leaves a reader who scrolled up in place when another reply arrives', async () => {
  const scrollIntoView = vi.fn()
  Element.prototype.scrollIntoView = scrollIntoView
  const { $groupChats } = await import('./group-chat')
  const { GroupChatWorkspace } = await import('./group-chat-view')
  const first = { id: 'm1', thread: 'a', from: { kind: 'member' as const, name: 'builder' }, text: 'first', at: 1 }
  const room = { log: [first], watermarks: {}, sessions: {}, engine: 'desktop' as const }

  $groupChats.set({ Reading: room })
  const { container, rerender } = render(<GroupChatWorkspace group="Reading" members={[{ name: 'builder' }]} />)

  const transcript = container.querySelector('[data-room-transcript]')!
  Object.defineProperties(transcript, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1000 },
    scrollTop: { value: 100 }
  })
  fireEvent.scroll(transcript)
  scrollIntoView.mockClear()

  $groupChats.set({ Reading: { ...room, log: [first, { ...first, id: 'm2', text: 'second', at: 2 }] } })
  // The SDK mock's useValue does not subscribe, so repaint by hand.
  rerender(<GroupChatWorkspace group="Reading" members={[{ name: 'builder' }]} />)

  expect(screen.getByText('second')).toBeTruthy()
  expect(scrollIntoView).not.toHaveBeenCalled()
})

it.each([
  ['follows your own thread reply', 'Replying', 'a', 1],
  ['stays put when your reply is refused', 'Refused', null, 0]
])('%s after you scrolled up', async (_, group, accepted, scrolls) => {
  const scrollIntoView = vi.fn()
  Element.prototype.scrollIntoView = scrollIntoView
  const { $groupChats } = await import('./group-chat')
  const { groupComposerDraftKey, updateGroupComposerDraft } = await import('./group-panes')
  const { GroupChatWorkspace } = await import('./group-chat-view')
  const first = { id: 'm1', thread: 'a', from: { kind: 'member' as const, name: 'builder' }, text: 'first', at: 1 }
  const room = { log: [first], watermarks: {}, sessions: {}, engine: 'desktop' as const }
  sendToGroupChat.mockReturnValue(accepted)

  $groupChats.set({ [group]: room })
  updateGroupComposerDraft(groupComposerDraftKey(group, room), draft => ({
    ...draft,
    activeReplyThread: 'a',
    replies: { a: 'mine' }
  }))
  const { container, rerender } = render(<GroupChatWorkspace group={group} members={[{ name: 'builder' }]} />)
  const transcript = container.querySelector('[data-room-transcript]')!
  Object.defineProperties(transcript, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1000 },
    scrollTop: { value: 100 }
  })
  fireEvent.scroll(transcript)
  scrollIntoView.mockClear()

  fireEvent.submit(transcript.querySelector('form')!)
  // The next line in the room, whether it is your reply or somebody else's.
  $groupChats.set({ [group]: { ...room, log: [first, { ...first, id: 'm2', text: 'next', at: 2 }] } })
  rerender(<GroupChatWorkspace group={group} members={[{ name: 'builder' }]} />)

  expect(sendToGroupChat).toHaveBeenLastCalledWith(group, expect.anything(), 'mine', 'a', [])
  expect(scrollIntoView).toHaveBeenCalledTimes(scrolls)
})

it('anchors the next room even after the reader scrolled up in the previous one', async () => {
  const scrollIntoView = vi.fn()
  Element.prototype.scrollIntoView = scrollIntoView
  const { $groupChats } = await import('./group-chat')
  const { GroupChatWorkspace } = await import('./group-chat-view')
  const entry = { id: 'm1', thread: 'a', from: { kind: 'member' as const, name: 'builder' }, text: 'first', at: 1 }
  const room = { log: [entry], watermarks: {}, sessions: {}, engine: 'desktop' as const }

  $groupChats.set({ Before: room, After: room })
  const { container, rerender } = render(<GroupChatWorkspace group="Before" members={[{ name: 'builder' }]} />)
  const transcript = container.querySelector('[data-room-transcript]')!
  Object.defineProperties(transcript, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1000 },
    scrollTop: { value: 100 }
  })
  fireEvent.scroll(transcript)
  scrollIntoView.mockClear()

  rerender(<GroupChatWorkspace group="After" members={[{ name: 'builder' }]} />)

  expect(scrollIntoView).toHaveBeenCalled()
})

it('removes Stop controls from historical working rows after the room settles', async () => {
  Element.prototype.scrollIntoView = vi.fn()

  const [{ $groupChats }, activity, { GroupChatWorkspace }] = await Promise.all([
    import('./group-chat'),
    import('./group-activity'),
    import('./group-chat-view')
  ])

  $groupChats.set({
    Settled: {
      epoch: 1,
      log: [],
      members: [{ name: 'builder' }],
      running: false,
      sessions: {},
      watermarks: {}
    }
  })
  activity.recordGroupActivity('Settled', { kind: 'working', member: 'builder' })
  activity.recordGroupActivity('Settled', { kind: 'replied', member: 'builder' })
  activity.recordGroupActivity('Settled', { kind: 'settled', member: null })

  render(<GroupChatWorkspace group="Settled" members={[{ name: 'builder' }]} />)
  // The room paints once the async group-driver gate resolves to the legacy workspace.
  await waitFor(() => expect(screen.getByRole('button', { name: /^Activity/ })).toBeTruthy())
  fireEvent.click(screen.getByRole('button', { name: /^Activity/ }))

  expect(screen.getByText('builder is working…')).toBeTruthy()
  expect(screen.getByText('builder replied')).toBeTruthy()
  expect(screen.getByText('turn settled')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
})
