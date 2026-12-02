import { useStore } from '@nanostores/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mutateSessionHttp } from '@/api/sessions'
import { group, split } from '@/components/pane-shell/tree/model'
import { $activeTreeGroup, $layoutTree } from '@/components/pane-shell/tree/store'
import { renameSession, type SessionInfo } from '@/hermes'
import { I18nProvider } from '@/i18n'
import { createClientSessionState } from '@/lib/chat-runtime'
import { isMacPlatform } from '@/lib/platform'
import { $renamingPath } from '@/store/file-actions'
import { resetBinding, setBinding } from '@/store/keybinds'
import {
  $activeSessionId,
  $selectedStoredSessionId,
  $sessions,
  _resetSessionOwnerHintsForTests,
  setSessionOwnerHint,
  setSessions
} from '@/store/session'
import { $sessionRenameHostMounted, $sessionRenameRequest } from '@/store/session-rename'
import {
  $botChatScopes,
  $sessionStates,
  $sessionTiles,
  recordSessionEventScope,
  type SessionTile
} from '@/store/session-states'

import { RouteTilePane } from '../chat/route-tile'
import { SessionRenameHost } from '../chat/session-tile'
import { ProjectTree } from '../right-sidebar/files/tree'
import { $workspaceIsPage, CAPABILITIES_ROUTE, SETTINGS_ROUTE } from '../routes'

import { useKeybinds } from './use-keybinds'

vi.mock('@/app/right-sidebar/terminal/terminals', () => ({
  closeActiveTerminal: vi.fn(),
  createTerminal: vi.fn(),
  cycleTerminal: vi.fn()
}))

vi.mock('@/themes/context', () => ({
  useTheme: () => ({ resolvedMode: 'light', setMode: vi.fn() })
}))

// The pages a route tile mounts, as one plain control each. Classic Capabilities
// carries no page marker of its own: only the route tile's wrapper says "page".
vi.mock('../page-views', () => {
  const page = (label: string) => () => <button type="button">{label}</button>

  return {
    ArtifactsView: page('Artifacts'),
    CapabilitiesView: page('Capabilities control'),
    ConnectionsView: page('Connections'),
    CronView: page('Cron'),
    InboxView: page('Inbox'),
    MessagingView: page('Messaging'),
    ProfilesView: page('Profiles'),
    SettingsView: page('Settings control')
  }
})

// The save's two REST doors, so the test sees which one the rename took. No
// gateway runs here, so the session.title RPC is skipped as on a reconnect.
vi.mock('@/api/sessions', async original => ({
  ...(await original<Record<string, unknown>>()),
  mutateSessionHttp: vi.fn(async () => ({}))
}))

vi.mock('@/hermes', async original => ({
  ...(await original<Record<string, unknown>>()),
  renameSession: vi.fn(async () => ({}))
}))

/** The stored id the shortcut asked the host to rename (null = none). */
const requested = () => $sessionRenameRequest.get()?.storedSessionId ?? null

const deps = {
  archiveSelectedSession: vi.fn(),
  openNewSessionTab: vi.fn(),
  requestGateway: vi.fn(),
  startFreshSession: vi.fn(),
  toggleCommandCenter: vi.fn(),
  toggleSelectedPin: vi.fn()
}

/** The window dispatcher, mounted like the app mounts it. */
function Keybinds({ children }: { children?: ReactNode }) {
  useKeybinds(deps)

  return <>{children}</>
}

function renderWithKeybinds(ui: ReactNode = null) {
  return render(
    <MemoryRouter>
      <I18nProvider configClient={null} initialLocale="en">
        <Keybinds>{ui}</Keybinds>
      </I18nProvider>
    </MemoryRouter>
  )
}

function pressF2(target: Element = window.document.body, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'F2', key: 'F2', ...init })

  act(() => {
    target.dispatchEvent(event)
  })

  return event
}

function focused<T extends HTMLElement>(element: T): T {
  window.document.body.append(element)
  element.focus()

  return element
}

/** The composer's editor: a contenteditable carrying the slot and, while it holds
 *  nothing, the `data-empty` marker rich-editor.ts keeps in step. jsdom has no
 *  `isContentEditable`, so the property is stated. */
function composer(empty: boolean): HTMLElement {
  const editor = window.document.createElement('div')
  editor.contentEditable = 'true'
  editor.tabIndex = 0
  editor.dataset.slot = 'composer-rich-input'
  Object.defineProperty(editor, 'isContentEditable', { value: true })

  if (empty) {
    editor.dataset.empty = ''
  } else {
    editor.textContent = 'half a message'
  }

  return focused(editor)
}

/** A backend row with messages: a session the backend holds. */
const row = (id: string, extra: Partial<SessionInfo> = {}) =>
  ({ id, message_count: 3, profile: 'default', title: `Title ${id}`, ...extra }) as unknown as SessionInfo

/** Main chat beside a tile, the tile's pane focused. */
function focusTile(storedSessionId: string) {
  $layoutTree.set(
    split('row', [group(['workspace'], { id: 'g-main' }), group([`session-tile:${storedSessionId}`], { id: 'g-tile' })])
  )
  $activeTreeGroup.set('g-tile')
}

beforeEach(() => {
  $selectedStoredSessionId.set('s1')
  setSessions([row('s1'), row('t1')])
  // This window shows conversations: it mounts the host, so it offers the action.
  $sessionRenameHostMounted.set(true)
})

afterEach(() => {
  cleanup()
  window.document.body.replaceChildren()
  $selectedStoredSessionId.set(null)
  $sessionRenameRequest.set(null)
  $botChatScopes.set({})
  $sessionTiles.set([])
  $layoutTree.set(null)
  $activeTreeGroup.set(null)
  $renamingPath.set(null)
  $workspaceIsPage.set(false)
  $sessionRenameHostMounted.set(false)
  setSessions([])
  vi.mocked(mutateSessionHttp).mockReset()
  vi.mocked(mutateSessionHttp).mockImplementation(async () => ({}))
  vi.mocked(renameSession).mockClear()
  resetBinding('session.rename')
})

describe('session.rename (F2) — which session, and where the key is left alone', () => {
  beforeEach(() => {
    renderWithKeybinds()
  })

  it('opens Rename for the session in use from plain chrome', () => {
    const event = pressF2()

    expect(event.defaultPrevented).toBe(true)
    expect(requested()).toBe('s1')
  })

  it('renames the focused tile, not the primary behind it', () => {
    focusTile('t1')

    pressF2()

    expect(requested()).toBe('t1')
  })

  it('does nothing for a canonical Bot Chat, whose title is its identity', () => {
    $botChatScopes.set({ s1: { workspaceMode: 'bots', workspaceTabTitle: 'Bot Chat' } })

    pressF2()

    expect(requested()).toBeNull()
  })

  it('does nothing for a Bot Chat tile either', () => {
    $sessionTiles.set([
      { storedSessionId: 't1', workspaceMode: 'bots', workspaceTabTitle: 'Bot Chat' } as unknown as SessionTile
    ])
    focusTile('t1')

    pressF2()

    expect(requested()).toBeNull()
  })

  it('does nothing with no stored session', () => {
    $selectedStoredSessionId.set(null)

    pressF2()

    expect(requested()).toBeNull()
  })

  it('does nothing for a session the backend does not hold yet (a ⌘T tab before its first send)', () => {
    $selectedStoredSessionId.set('reserved')

    pressF2()

    expect(requested()).toBeNull()
  })

  it('leaves F2 to a focused text field', () => {
    const event = pressF2(focused(window.document.createElement('input')))

    expect(event.defaultPrevented).toBe(false)
    expect(requested()).toBeNull()
  })

  it('leaves F2 to a composer holding text', () => {
    const event = pressF2(composer(false))

    expect(event.defaultPrevented).toBe(false)
    expect(requested()).toBeNull()
  })

  it('renames from the EMPTY composer: it has no text for the key to act on', () => {
    pressF2(composer(true))

    expect(requested()).toBe('s1')
  })

  it('leaves the key to an open dialog', () => {
    const dialog = window.document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    const button = window.document.createElement('button')
    dialog.append(button)
    focused(dialog)
    button.focus()

    const event = pressF2(button)

    expect(event.defaultPrevented).toBe(false)
    expect(requested()).toBeNull()
  })

  it('leaves the key alone on a full page in the main pane, and renames a chat tile focused beside it', () => {
    $workspaceIsPage.set(true)

    expect(pressF2().defaultPrevented).toBe(false)
    expect(requested()).toBeNull()

    focusTile('t1')
    pressF2()

    expect(requested()).toBe('t1')
  })

  it('a window without the host (the HUD, the browser pop-out) does not take the key at all', () => {
    $sessionRenameHostMounted.set(false)

    const event = pressF2()

    expect(event.defaultPrevented).toBe(false)
    expect(requested()).toBeNull()
  })

  it('follows a rebind: the new chord renames and F2 no longer does', () => {
    setBinding('session.rename', ['mod+shift+r'])

    pressF2()
    expect(requested()).toBeNull()

    act(() => {
      window.document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          code: 'KeyR',
          ctrlKey: !isMacPlatform(),
          key: 'R',
          metaKey: isMacPlatform(),
          shiftKey: true
        })
      )
    })

    expect(requested()).toBe('s1')
  })
})

describe('session.rename (F2) — a page in a split keeps the key', () => {
  it.each([
    ['Capabilities', CAPABILITIES_ROUTE, 'Capabilities control'],
    ['Settings', SETTINGS_ROUTE, 'Settings control']
  ])('%s opened in a split: F2 on its control renames nothing; the chat still answers', (_name, path, label) => {
    renderWithKeybinds(<RouteTilePane path={path} />)

    const control = screen.getByRole('button', { name: label })
    control.focus()
    const event = pressF2(control)

    expect(event.defaultPrevented).toBe(false)
    expect(requested()).toBeNull()

    // The chat's own chrome (here: outside the page) still renames the chat.
    control.blur()
    pressF2()
    expect(requested()).toBe('s1')
  })
})

describe('session.rename (F2) — the real host', () => {
  const OWNER = { connectionId: 'remote', profile: 'default' }

  /** Reads the row title the sidebar and the tab read. */
  function TitleProbe({ id }: { id: string }) {
    const title = useStore($sessions).find(candidate => candidate.id === id)?.title

    return <div data-testid="title">{title}</div>
  }

  beforeEach(() => {
    // A tile owned by ANOTHER machine whose profile has this window's name; its row is that
    // machine's.
    setSessions([row('s1'), row('t-remote', { connection_id: OWNER.connectionId, title: 'Old title' })])
    $sessionTiles.set([{ ownerRoute: OWNER, storedSessionId: 't-remote' } as unknown as SessionTile])
    focusTile('t-remote')
  })

  it('F2 → one Rename dialog → Save writes through the owning connection, and the title shows', async () => {
    renderWithKeybinds(
      <>
        <SessionRenameHost />
        <TitleProbe id="t-remote" />
      </>
    )

    pressF2()

    const dialog = await screen.findByRole('dialog')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    const input = within(dialog).getByRole('textbox') as HTMLInputElement
    expect(input.value).toBe('Old title')

    fireEvent.change(input, { target: { value: 'New title' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mutateSessionHttp).toHaveBeenCalledWith('t-remote', 'PATCH', { title: 'New title' }, OWNER)
    expect(renameSession).not.toHaveBeenCalled()
    expect(screen.getByTestId('title').textContent).toBe('New title')
  })

  it('after a rename, the next F2 shows the new title, not the one before it', async () => {
    renderWithKeybinds(<SessionRenameHost />)

    pressF2()
    let dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'x' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    pressF2()
    dialog = await screen.findByRole('dialog')
    expect((within(dialog).getByRole('textbox') as HTMLInputElement).value).toBe('x')
  })

  it('Cancel puts focus back in the empty composer the key was pressed in', async () => {
    renderWithKeybinds(<SessionRenameHost />)
    const editor = composer(true)

    pressF2(editor)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(window.document.activeElement).toBe(editor))
    expect(mutateSessionHttp).not.toHaveBeenCalled()
  })

  it('Escape puts focus back on the control the key was pressed on', async () => {
    renderWithKeybinds(<SessionRenameHost />)
    const tab = focused(window.document.createElement('button'))

    pressF2(tab)
    const input = within(await screen.findByRole('dialog')).getByRole('textbox')
    expect(window.document.activeElement).toBe(input)

    fireEvent.keyDown(input, { key: 'Escape' })

    await waitFor(() => expect(window.document.activeElement).toBe(tab))
  })

  it('a save still in flight for A, closed by ×, cannot close the Rename then opened for B', async () => {
    let finishA: (value: unknown) => void = () => {}
    vi.mocked(mutateSessionHttp).mockImplementationOnce(() => new Promise(resolve => (finishA = resolve)))
    setSessions([row('s1'), row('t-remote', { title: 'Old title' }), row('t-b', { title: 'B title' })])
    $sessionTiles.set([
      { ownerRoute: OWNER, storedSessionId: 't-remote' } as unknown as SessionTile,
      { ownerRoute: OWNER, storedSessionId: 't-b' } as unknown as SessionTile
    ])
    renderWithKeybinds(<SessionRenameHost />)

    pressF2()
    const dialogA = await screen.findByRole('dialog')
    fireEvent.change(within(dialogA).getByRole('textbox'), { target: { value: 'A renamed' } })
    fireEvent.click(within(dialogA).getByRole('button', { name: 'Save' }))
    fireEvent.click(within(dialogA).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    focusTile('t-b')
    pressF2()
    const dialogB = await screen.findByRole('dialog')
    expect((within(dialogB).getByRole('textbox') as HTMLInputElement).value).toBe('B title')
    // B's dialog is its own: A's pending save does not hold its Save button.
    expect(within(dialogB).getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false)

    await act(async () => {
      finishA({})
    })

    expect(screen.getByRole('dialog')).toBe(dialogB)
    expect(requested()).toBe('t-b')
  })

  it('a non-renameable session in the same harness opens nothing', () => {
    $sessionTiles.set([
      { storedSessionId: 't-remote', workspaceMode: 'bots', workspaceTabTitle: 'Bot Chat' } as unknown as SessionTile
    ])
    renderWithKeybinds(<SessionRenameHost />)

    pressF2()

    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('mounting the host is what offers the key in a window (the main shell)', () => {
    $sessionRenameHostMounted.set(false)
    renderWithKeybinds(<SessionRenameHost />)

    expect(pressF2().defaultPrevented).toBe(true)
    expect(requested()).toBe('t-remote')
  })
})

describe('session.rename (F2) — the file tree keeps its own F2', () => {
  const DOM_RECT = {
    bottom: 600,
    height: 600,
    left: 0,
    right: 240,
    toJSON: () => ({}),
    top: 0,
    width: 240,
    x: 0,
    y: 0
  } as DOMRect

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', undefined)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => DOM_RECT)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('renames the selected file only — the session in use is not renamed too', async () => {
    renderWithKeybinds(
      <ProjectTree
        collapseNonce={0}
        cwd="/w"
        data={[{ id: '/w/a.ts', isDirectory: false, name: 'a.ts' }]}
        onActivateFile={vi.fn()}
        onActivateFolder={vi.fn()}
        onLoadChildren={vi.fn()}
        onNodeOpenChange={vi.fn()}
        onPreviewFile={vi.fn()}
        openState={{}}
      />
    )

    const file = await screen.findByText('a.ts')
    fireEvent.click(file)
    const treeRow = file.closest<HTMLElement>('[role="treeitem"]') ?? file
    treeRow.focus()

    pressF2(treeRow)

    await waitFor(() => expect($renamingPath.get()).toBe('/w/a.ts'))
    expect(requested()).toBeNull()
  })
})

describe('session.rename (F2) — the main chat renames on the gateway it is open on', () => {
  // Twins: one id and profile on two connections (All Profiles). A is listed first; B is open.
  const A = { connectionId: 'gw-a', profile: 'default' }
  const B = { connectionId: 'gw-b', profile: 'default' }
  let runtime = 0

  /** Opens the twin in the main pane, on runtime `id`, with no tile. */
  function openMain(rows: SessionInfo[]): string {
    const id = `rt-twin-${++runtime}`
    setSessions(rows)
    $selectedStoredSessionId.set('twin')
    $activeSessionId.set(id)
    $sessionStates.set({ [id]: { ...createClientSessionState(), storedSessionId: 'twin' } })

    return id
  }

  const twins = (countA = 3, countB = 3) => [
    row('twin', { connection_id: A.connectionId, message_count: countA, title: 'Old title' }),
    row('twin', { connection_id: B.connectionId, message_count: countB, title: 'Old title' })
  ]

  afterEach(() => {
    $activeSessionId.set(null)
    $sessionStates.set({})
    _resetSessionOwnerHintsForTests({ storage: true })
  })

  it('A first in recents, B open in the main pane: Save PATCHes B', async () => {
    recordSessionEventScope({ ...B, session_id: openMain(twins()) })
    renderWithKeybinds(<SessionRenameHost />)

    pressF2()

    const dialog = await screen.findByRole('dialog')
    expect($sessionRenameRequest.get()?.ownerRoute).toMatchObject(B)
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'New title' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(mutateSessionHttp).toHaveBeenCalledTimes(1))
    expect(mutateSessionHttp).toHaveBeenCalledWith('twin', 'PATCH', { title: 'New title' }, expect.objectContaining(B))
  })

  it('the owner the open recorded counts when the runtime has proved none', () => {
    openMain(twins())
    setSessionOwnerHint('twin', B)
    renderWithKeybinds()

    pressF2()

    expect($sessionRenameRequest.get()?.ownerRoute).toMatchObject(B)
  })

  it('control: twins with nothing proving which one is open rename nothing', () => {
    openMain(twins())
    renderWithKeybinds()

    pressF2()

    expect(requested()).toBeNull()
  })

  it('control: one listed owner is the owner', () => {
    openMain([row('twin', { connection_id: A.connectionId })])
    renderWithKeybinds()

    pressF2()

    expect($sessionRenameRequest.get()?.ownerRoute).toMatchObject(A)
  })

  it("an untagged row (the ambient backend's) is proof for the owner the runtime proved", () => {
    recordSessionEventScope({ ...A, session_id: openMain([row('twin')]) })
    renderWithKeybinds()

    pressF2()

    expect($sessionRenameRequest.get()?.ownerRoute).toMatchObject(A)
  })

  it("the persistence proof is the open owner's: B with no message is not renamed though A has some", () => {
    recordSessionEventScope({ ...B, session_id: openMain(twins(3, 0)) })
    renderWithKeybinds()

    pressF2()

    expect(requested()).toBeNull()
  })
})
