import * as sdk from '@hermes/plugin-sdk'
import { $replyTargets, atom, Button, chatSurfaceProps, host, LruCache, randomUuid, setReplyTarget, SurfaceChatBar, surfaceComposerKey, useValue } from '@hermes/plugin-sdk'
import { type ComponentProps, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { type CanonicalDriverStatus, CanonicalGroupCycle, CanonicalGroupNotices, CanonicalGroupTyping, canonicalMemberName, useCanonicalRoomLive, useSameValue, withoutOfflineWaits } from './canonical-group-activity'
import type { CanonicalGroupAttachment as Attachment } from './canonical-group-attachments'
import { type GroupMethods, offersGroupMethod, offersGroupSafetyMethod, useGroupMethods } from './canonical-group-capabilities'
import { RoomPendingSend, roomReplyTarget, roomReplyThread, useRoomFiles, useRoomMentions, useRoomMessages } from './canonical-group-composer'
import { CanonicalPendingCard, useCanonicalRoomAttention, useStickToBottom } from './canonical-group-details'
import { useCanonicalGroupDraft } from './canonical-group-draft'
import { CanonicalGroupHeader } from './canonical-group-header'
import { type CanonicalGroupEvent, CanonicalGroupHistory } from './canonical-group-history'
import { useCanonicalGroupLabels } from './canonical-group-labels'
import { addressSpokenWords, markRoomLead } from './canonical-group-lead'
import { keepRoomLog, proveKeptLog, type ReadLogPage, readNewEvents, useAppliedLog, useLogBackfill } from './canonical-group-log'
import { useCanonicalGroupMemberEditor } from './canonical-group-member-editor'
import { useShownMembers } from './canonical-group-names'
import { publishGroupOverview, unpublishGroupOverview } from './canonical-group-overview'
import { peerRenewalBeforeSend, usePeerRenewal } from './canonical-group-peer-join'
import { $roomMenuAction, canonicalGroupKey, endCanonicalGroup, refreshGatewayGroupRooms, registerCanonicalGroup } from './canonical-group-registry'
import { CanonicalGroupRoomSettingsDialog } from './canonical-group-room-settings'
import { attemptCanonicalGroupSend, prepareCanonicalGroupSend, readCanonicalGroupSend, replaceCanonicalGroupSend, retireCanonicalGroupSend, withdrawCanonicalGroupSend } from './canonical-group-send'
import type { PreparedCanonicalGroupSend } from './canonical-group-send'
import { actCanonicalGroup, canonicalGroupProfileRoute, canonicalGroupRequest, disbandCanonicalGroup } from './canonical-groups'
import type { CanonicalGroupBinding, CanonicalPendingAction, CanonicalRoom, CanonicalRoomContext, CanonicalRoomMember } from './canonical-groups'
import { $groupMainTabsRev } from './group-panes'
import { RoomBotAvatar } from './group-room-avatar'
import type { MemberStatus } from './group-room-status'
import { RoomMessage } from './group-room-ui'
import { rejectGroupSlashCommand } from './group-slash'
import { retainRouteSocket } from './route-lease'

type RoomEvent = CanonicalGroupEvent
interface RoomDriverStatus extends CanonicalDriverStatus<CanonicalPendingAction> {
  /** Continues a paused discussion may get; absent on runtimes without `groups.continue`. */
  max_continues?: number
  routing_modes?: string[]
}
interface Words { text: string; attachments: Attachment[]; thread_id?: string }
/** What became of one intent: in the room; provably not; maybe; or finished with by another window. */
type Delivery = 'elsewhere' | 'posted' | 'unknown' | 'unsent'
type SubmitOptions = Parameters<ComponentProps<typeof SurfaceChatBar>['onSubmit']>[1]
interface SendRun { stopped: boolean; posted: boolean; settled: Promise<boolean> }
interface RoomState {
  room: CanonicalRoom & { authority_epoch?: number; latest_seq?: number; updated_at?: number }
  workspace?: string | null
  context?: CanonicalRoomContext | null
  driver_status?: RoomDriverStatus
  change_events?: boolean
}

// The folder is on the group chat's own machine: members there work in it, a member on another
// machine keeps its own. An older gateway does not list the method.
const supportsRoomWorkspace = (methods: GroupMethods, state: RoomState | null) =>
  methods?.has('groups.workspace.set') && state?.driver_status &&
  Boolean(state.room.members?.some(member => member.target?.kind !== 'peer'))

const sameGroupPayload = (payload: Record<string, unknown>, { text, attachments, thread_id: thread }: Words) =>
  payload.text === text && JSON.stringify(payload.attachments ?? []) === JSON.stringify(attachments) &&
  // Preparing mints a thread for a new conversation, so only a reply's thread must match.
  (thread === undefined || payload.thread_id === thread)

// A backend that broadcasts groups.changed (groups.state says change_events) moves the view on push; the
// poll is then only a backstop for a lost signal. Older backends keep the 2 s poll.
const ROOM_POLL_MS = 2000
const ROOM_BACKSTOP_MS = 15_000


/** One room read: `current` settles when it ends, `next` is the one read queued behind it, `answered` once its
 *  groups.state reply is in. */
type RoomRead = { current: Promise<void>; next?: Promise<void>; answered?: boolean }

// Both groups.send dispatchers mark a refusal raised before the user event committed (and only
// that) `admitted: false`: proof that this request posted nothing. A reason or code alone is not:
// the same `invalid_params` or 4111 can follow a committed event.
const admittedNothing = (error: unknown) =>
  (error as { data?: { admitted?: unknown } } | null)?.data?.admitted === false

/** A Send is delivered only by a receipt for this exact intent. */
function confirmSend(result: unknown, eventId: string, unconfirmed: string) {
  const receipt = result as { accepted?: unknown; client_event_id?: unknown } | null

  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
    (Object.hasOwn(receipt, 'accepted') && receipt.accepted !== true) || receipt.client_event_id !== eventId) {
    throw new Error(unconfirmed)
  }
}

const NO_MEMBERS: CanonicalRoomMember[] = []
const NO_OVERVIEW_OPEN = atom(false)
const NO_OVERVIEW_KEY = atom<null | string>(null)
const usePortalShell = 'usePortalShell' in sdk ? sdk.usePortalShell : undefined
const trackRoomView = 'trackRoomView' in sdk ? sdk.trackRoomView : undefined

function useGroupOverviewBridge({
  binding,
  busy,
  changeWorkspace,
  events,
  methods,
  openMembers,
  openSettings,
  paneId,
  refreshAfterChange,
  roomKey,
  roomWorking,
  scroller,
  settingsOpen,
  state,
  statuses,
  visible,
  workspaceBusy
}: {
  binding: CanonicalGroupBinding
  busy: boolean
  changeWorkspace: (cwd: string) => Promise<void>
  events: RoomEvent[]
  methods: GroupMethods
  openMembers?: (trigger: HTMLElement) => void
  openSettings: () => void
  paneId?: string
  refreshAfterChange: () => Promise<void>
  roomKey: string
  roomWorking: boolean
  scroller: React.RefObject<HTMLDivElement | null>
  settingsOpen: boolean
  state: RoomState | null
  statuses: Map<string, MemberStatus>
  visible: boolean
  workspaceBusy: boolean
}) {
  const portal = usePortalShell?.() ?? false
  const hasActiveOverviewKey = Boolean(host.state && 'activeOverviewKey' in host.state && host.state.activeOverviewKey)
  const activeOverviewKey = useValue(hasActiveOverviewKey ? host.state.activeOverviewKey : NO_OVERVIEW_KEY)
  const overviewOpen = useValue(host.state && 'overviewOpen' in host.state && host.state.overviewOpen ? host.state.overviewOpen : NO_OVERVIEW_OPEN)
  const canManageMembers = Boolean(openMembers)

  const reviewAction = (action: CanonicalPendingAction) => {
    const card = scroller.current?.querySelector<HTMLElement>(
      `[data-pending-action="${action.kind}"][data-task-id="${action.task_id}"]`
    )

    card?.scrollIntoView?.({ block: 'center' })
    card?.focus?.({ preventScroll: true })
  }

  const actions = useRef({
    changeWorkspace,
    onManageMembers: openMembers,
    onOpenSettings: openSettings,
    onReviewAction: reviewAction,
    onSaved: refreshAfterChange
  })
  actions.current = {
    changeWorkspace,
    onManageMembers: openMembers,
    onOpenSettings: openSettings,
    onReviewAction: reviewAction,
    onSaved: refreshAfterChange
  }

  useEffect(() => {
    if (!visible || !state?.room) {
      unpublishGroupOverview(roomKey)

      return
    }

    publishGroupOverview({
      binding,
      busy,
      context: state.context,
      driver: state.driver_status,
      events,
      key: roomKey,
      methods,
      onManageMembers: canManageMembers ? trigger => actions.current.onManageMembers?.(trigger) : undefined,
      onOpenSettings: state.context != null ? () => actions.current.onOpenSettings() : undefined,
      onReviewAction: action => actions.current.onReviewAction(action),
      onSaved: () => actions.current.onSaved(),
      paneId,
      room: { ...state.room, members: markRoomLead(state.room.members, state.context) },
      statuses,
      working: roomWorking,
      workspace: paneId && supportsRoomWorkspace(methods, state)
        ? {
            connectionId: binding.connectionId,
            profile: binding.profile,
            cwd: state.workspace ?? '',
            busy: workspaceBusy,
            change: cwd => actions.current.changeWorkspace(cwd)
          }
        : undefined
    })
  }, [binding, busy, canManageMembers, events, methods, paneId, roomKey, roomWorking, state, statuses, visible, workspaceBusy])

  useEffect(() => () => unpublishGroupOverview(roomKey), [roomKey])

  const detailsOpen = portal ? (hasActiveOverviewKey ? activeOverviewKey === roomKey : overviewOpen) : settingsOpen

  const toggleOverview = () => {
    if (!portal) {
      if (state?.context != null) {
        openSettings()
      }

      return
    }

    if (typeof host.toggleOverviewPane === 'function') {
      host.toggleOverviewPane(paneId)
    }
  }

  return { detailsOpen, toggleOverview }
}

export function CanonicalGroupWorkspace({ binding, visible = true, onBack, onReplaced, paneId }: {
  binding: CanonicalGroupBinding; visible?: boolean; onBack?: () => void; onReplaced?: (key: string) => void; paneId?: string
}) {
  // Remount on identity changes: old polls and pending confirmations never cross rooms.
  return <CanonicalRoomView binding={binding} key={JSON.stringify([binding.connectionId, binding.profile, binding.roomId])} onBack={onBack} onReplaced={onReplaced} paneId={paneId} visible={visible} />
}


/** The room's current name on its tab, whoever renamed it. Read again on every tab open: opening a room
 *  that is already open puts back the name its opener knew. */
function useRoomTabTitle(paneId: string | undefined, name: string | undefined) {
  const opens = useValue($groupMainTabsRev)

  useEffect(() => {
    if (paneId && name && typeof host.setWorkspaceTitle === 'function') {host.setWorkspaceTitle(paneId, name)}
  }, [name, opens, paneId])
}

function CanonicalRoomView({ binding: initialBinding, visible, onBack, onReplaced, paneId }: {
  binding: CanonicalGroupBinding; visible: boolean; onBack?: () => void; onReplaced?: (key: string) => void; paneId?: string
}) {
  const [binding] = useState(() => ({ ...initialBinding }))
  const roomKey = canonicalGroupKey(binding, binding.roomId)
  const labels = useCanonicalGroupLabels()
  const methods = useGroupMethods(binding, visible)
  // The bots of this group chat open pages beside it only while a window has it open.
  useEffect(() => trackRoomView?.(binding.roomId, visible), [binding, visible])
  const [state, setState] = useState<RoomState | null>(null)
  useRoomTabTitle(paneId, state?.room?.name)
  const [events, setEvents] = useState<RoomEvent[]>([])
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  // Only remembers which handed-back Send filled the composer: the composer owns the draft itself.
  const { showSend, settleSend, storedDraft } = useCanonicalGroupDraft(roomKey)
  const [restored, setRestored] = useState(false)
  const [journalError, setJournalError] = useState('')
  const [journalAttempt, setJournalAttempt] = useState(0)
  // An intent that may or may not be in the room. The journal owns its words: the composer is free, and
  // nothing new is sent before this one is settled.
  const [pending, showPending] = useState<PreparedCanonicalGroupSend | null>(null)
  const pendingNow = useRef<PreparedCanonicalGroupSend | null>(null)

  const setPending = (entry: PreparedCanonicalGroupSend | null) => {
    pendingNow.current = entry

    if (alive.current) {showPending(entry)}
  }

  // Only a journal entry found on mount is "restored".
  const [restoredPending, setRestoredPending] = useState(false)
  // The words on their way, shown in the transcript until the room's log has them.
  const [leaving, setLeaving] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  // Settles when the running mutation does: a Send pressed meanwhile waits its turn.
  const idle = useRef<Promise<void>>(Promise.resolve())
  const stops = useRef(0)
  const alive = useRef(true)
  const [discard, setDiscard] = useState<CanonicalPendingAction | null>(null)
  const [stopping, setStopping] = useState(false)
  const stopPending = useRef(false)
  // One cancellation intent survives uncertain replies until new work starts or Stop is confirmed.
  const stopIntent = useRef<string | null>(null)
  const [notice, setNotice] = useState<'' | 'stopped'>('')
  const [sendHint, setSendHint] = useState('')
  const revision = useRef(0)
  const surfaceKey = surfaceComposerKey(`group-room:${roomKey}`)
  const surfaceId = useId()
  const files = useRoomFiles(binding, offersGroupMethod(methods, 'groups.attachment.upload'))
  const reply = useValue($replyTargets)[surfaceKey]
  // A handed-back journal entry keeps its thread even without a visible quote.
  const draftThread = useRef<string | undefined>(undefined)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const startRename = useRef<() => void>(null)
  const menuAction = useValue($roomMenuAction)
  const [pendingAction, setPendingAction] = useState<typeof menuAction>(null)
  const [fresh, setFresh] = useState(false)
  useEffect(() => {
    if (!visible) {setFresh(false)}
    if (!visible || (menuAction && menuAction.key !== roomKey)) {
      setPendingAction(null)
      return
    }
    if (!menuAction || $roomMenuAction.get() !== menuAction) {return}
    // The navigation timeout must not limit a successful room's gateway read.
    $roomMenuAction.set(null)
    setPendingAction(menuAction)
  }, [menuAction, roomKey, visible])
  useEffect(() => {
    if (!visible || menuAction || !pendingAction || pendingAction.key !== roomKey) {return}
    if (!fresh || !state?.room || busy || (pendingAction.action === 'rename' && methods === undefined)) {return}
    setPendingAction(null)
    const settings = pendingAction.action === 'settings'
    if (settings ? state.context == null : !offersGroupMethod(methods, 'groups.rename')) {
      setError(`${settings ? labels.roomSettings : labels.rename}: ${labels.statusUnavailable}`)
    } else if (settings) {
      setSettingsOpen(true)
    } else {
      startRename.current?.()
    }
  }, [busy, fresh, labels, menuAction, methods, pendingAction, roomKey, state, visible])
  const scroller = useStickToBottom()
  // An intent handed back for editing (nothing of it admitted): the next Send replaces it.
  const editing = useRef<string | null>(null)
  // A delivered intent whose journal cleanup failed: retired before the next Send may prepare.
  const delivered = useRef<string | null>(null)
  // The Send in progress, which a Stop pressed now must cover; `settled` says whether it may have posted.
  const sending = useRef<SendRun | null>(null)

  // eslint-disable-next-line hermes-desktop/no-atom-mirrored-ref -- mounted lifetime, not a reactive store mirror
  useEffect(() => {
    alive.current = true

    return () => { alive.current = false; revision.current++ }
  }, [])

  // Send stays locked until the journal is read: a pending intent must never be sent twice. A
  // failed read only reads again; it never writes, so a journal that recovers keeps its intent.
  // eslint-disable-next-line hermes-desktop/no-atom-mirrored-ref -- journal hydration, not a reactive store mirror
  useEffect(() => {
    let cancelled = false
    setJournalError('')
    void readCanonicalGroupSend(binding).then(async entry => {
      if (cancelled) {return}

      const shown = storedDraft().send

      // Another window finished with words handed back into this composer. Untouched, they leave it;
      // edited ones stay, and their next Send still hears that first.
      if (shown && shown.eventId !== entry?.params.event_id) {
        if (await host.composer.getDraft(surfaceKey) === shown.text && await host.composer.setDraft(surfaceKey, '')) {
          for (const file of shown.attachments) {files.scope.remove(`room-file:${file.attachment_id}`)}
        } else {editing.current = shown.eventId}

        settleSend(shown.eventId)
      }

      // An intent handed back for editing (nothing of it in the room) reopens as an editable draft.
      if (entry?.handedBack) {
        editing.current = entry.params.event_id
        showSend(entry.params.event_id, wordsOf(entry), { returned: true })
        void handBack(entry, true)
      } else if (entry) {
        setPending(entry)
        setRestoredPending(true)
      }

      if (!cancelled) {setRestored(true)}
    }).catch(e => { if (!cancelled) {setJournalError(e instanceof Error ? e.message : String(e))} })

    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handBack reads only refs and this mount's composer
  }, [binding, journalAttempt, settleSend, showSend, storedDraft])

  const readFailure = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)

    return /timed out|timeout/i.test(message) ? labels.readTimedOut :
      [labels.readTimedOut, labels.invalidLogCursor].includes(message) ? message : labels.groupsUnreachable
  }

  // The applied log and its authority epoch, read only after its last seq (the cursor): a refresh asks for what
  // is new, not the whole room. A long room's first read brings its newest events; the backfill adds the rest.
  const { applied, unproven } = useAppliedLog(roomKey)
  const changeEvents = useRef(false)

  // One room read at a time for every caller (poll, push, a mutation's settle, Refresh, settings saved). A call
  // during a read queues ONE read after it (shared by every caller that lands meanwhile) and resolves when that
  // read ends, so a caller never waits for a busy room to fall quiet and no two reads overlap. A mutation's
  // settle drops the read in flight (refreshAfterChange).
  // `answered`: its groups.state reply is in, so a reconnect from here on may have lost pushes it did not see.
  const reading = useRef<RoomRead | null>(null)
  // The shown view's poll timer: every read clears it when it starts and re-arms it when it ends.
  const pollTimer = useRef<{ started: () => void; ended: (failed: boolean) => void } | null>(null)

  const refresh = (): Promise<void> => {
    const flight = reading.current

    if (flight) {
      flight.next ??= flight.current.catch(() => undefined).then(() => alive.current ? refresh() : undefined)

      return flight.next
    }

    // Published before its first request goes out, so an event that request causes (its own dial's
    // gateway.ready) already sees it in flight; `current` settles as the read does.
    let settle!: (outcome: Promise<void>) => void
    const read: RoomRead = { current: new Promise<void>(resolve => { settle = resolve }) }
    reading.current = read
    pollTimer.current?.started()
    settle(readRoom(read).then(
      () => { pollTimer.current?.ended(!!applied.current.replaced) },
      error => {
        pollTimer.current?.ended(true)

        throw new Error(readFailure(error))
      }
    ).finally(() => { if (reading.current === read) {reading.current = null} }))

    return read.current
  }

  // After a mutation: a read in flight started before it, so its answer is dropped and one more read follows.
  const refreshAfterChange = () => {
    revision.current++

    return refresh()
  }

  const readPage: ReadLogPage = (since_seq, limit) => canonicalGroupRequest(binding, 'groups.log', { room_id: binding.roomId, since_seq, limit })

  const { backfill, error: olderError } = useLogBackfill({
    alive, applied, describe: readFailure, invalidCursor: labels.invalidLogCursor, readPage,
    onFilled: log => { keepRoomLog(roomKey, applied.current); setEvents(log) },
    onRetry: () => {
      // A read in flight on a replaced log would put it back: its answer is dropped.
      if (applied.current.replaced) {revision.current++}
      pollTimer.current?.ended(true)
    }
  })

  const readRoom = async (read: RoomRead) => {
    const version = ++revision.current
    const answer = canonicalGroupRequest<RoomState>(binding, 'groups.state', { room_id: binding.roomId })
    const kept = unproven.current ? proveKeptLog(readPage, applied.current, labels.invalidLogCursor) : undefined
    const snapshot = await answer
    read.answered = true
    const room = snapshot.room ?? {}
    const { continues, pages } = await readNewEvents(readPage, applied.current, room, labels.invalidLogCursor, kept)

    if (alive.current && version === revision.current) {
      // Read again after the wait: the backfill may have put older events in front meanwhile.
      const held = continues ? applied.current.log : []
      // Nothing new keeps the same array: status-only pushes and backstop polls allocate nothing per event.
      const log = pages.length ? held.concat(...pages) : held

      // An unchanged log keeps its identity, so the derived history (handoffs, outcomes) is not recomputed.
      applied.current = { epoch: room.authority_epoch, log }
      unproven.current = false
      keepRoomLog(roomKey, applied.current)
      changeEvents.current = snapshot.change_events === true
      setState(snapshot)
      if (pollTimer.current) {setFresh(true)}

      // The stop notice tells people to use Retry or Discard on kept turns: it stays while any wait.
      if (snapshot.driver_status && !snapshot.driver_status.working && !snapshot.driver_status.counts?.stopping &&
        !snapshot.driver_status.pending_actions?.length) {
        setNotice(current => current === 'stopped' ? '' : current)
      }

      setEvents(log)
      setReadError('')
      void backfill()
    }
  }

  // eslint-disable-next-line hermes-desktop/no-atom-mirrored-ref -- the shown view's poll timer, socket lease and push listeners
  useEffect(() => {
    if (!visible) {return}
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let release: (() => void) | null = null

    const poll = () => { void refresh().catch(e => { if (!cancelled) {setReadError(readFailure(e))} }) }

    // A read that ends re-arms the one timer, so a push mid-wait restarts the wait. The slow backstop needs
    // pushes that can arrive: a backend that sends them, and the route's socket held open (the lease, below).
    // A failed read (the route may be down, so its pushes are lost too) retries on the fast poll, whoever
    // started it; each fast read dials the route, and that ready asks for a missing lease again.
    pollTimer.current = {
      started: () => clearTimeout(timer),
      ended: failed => {
        clearTimeout(timer)
        timer = setTimeout(poll, changeEvents.current && release && !failed ? ROOM_BACKSTOP_MS : ROOM_POLL_MS)
      }
    }

    // groups.changed only reaches this window over an open socket to the room's backend; a secondary
    // route's socket (a local room under a remote primary, too) otherwise closes between reads, and the
    // slow backstop would then be the only update. A lease that lands after the view closed is let go; one
    // that failed is asked for again when the route reconnects.
    let leasing = false

    const lease = () => {
      if (release || leasing) {return}
      leasing = true
      void retainRouteSocket(canonicalGroupProfileRoute(binding)).then(granted => {
        leasing = false

        if (cancelled) {granted?.()} else {release = granted}
      })
    }

    // An untagged event comes from the local/legacy primary socket, which may carry this room's route too.
    const fromThisRoute = (event: unknown) => {
      const source = String((event as { connectionId?: string }).connectionId || '').trim()

      return !source || source === binding.connectionId
    }

    // One naming rooms refreshes only their views (no list: something process-wide moved). The same broadcast
    // reaches this window once per socket open to its backend: a broadcast_id this view already read for is a
    // copy, and queues no second read. A push without one (an older backend) always reads.
    const seenBroadcasts = new LruCache<string, true>(64)  // copies land ms apart: a short memory is enough

    const unsubscribe = typeof host.onEvent === 'function'
      ? host.onEvent('groups.changed', event => {
        const { room_ids: rooms, broadcast_id: id } = (event as { payload?: { room_ids?: unknown; broadcast_id?: unknown } }).payload ?? {}

        if (cancelled || !fromThisRoute(event) || (Array.isArray(rooms) && !rooms.includes(binding.roomId))) {return}

        if (typeof id === 'string' && id) {
          if (seenBroadcasts.has(id)) {return}

          seenBroadcasts.set(id, true)
        }

        poll()
      })
      : undefined

    // A reconnect loses every push sent while the route's socket was down: re-read now, not at the backstop.
    // A read dials the route itself: a gateway.ready before its groups.state reply is the read's own dial. One
    // after the reply is a real reconnect the read may have missed, but only while the lease holds the socket
    // open: without it every request (the read's log pages too) redials, so a ready during an answered read
    // is its own dial again, re-reading on it would loop, and no push could have reached a closed socket.
    const unsubscribeReady = typeof host.onEvent === 'function'
      ? host.onEvent('gateway.ready', event => {
        if (cancelled || !fromThisRoute(event)) {return}
        lease()

        if (!reading.current || (reading.current.answered && release)) {poll()}
      })
      : undefined

    lease()
    poll()

    return () => {
      cancelled = true
      revision.current++
      clearTimeout(timer)
      pollTimer.current = null
      unsubscribe?.()
      unsubscribeReady?.()
      release?.()
    }
    // The keyed parent freezes the authority binding for this lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  const mutate = async (operation: () => Promise<unknown>, after: () => unknown = refreshAfterChange) => {
    if (busyRef.current) {return}
    busyRef.current = true
    let settled!: () => void
    idle.current = new Promise<void>(resolve => { settled = resolve })
    setBusy(true)
    setError('')

    try { await operation();

 if (alive.current) {await after()} }
    catch (e) { if (alive.current) {setError(e instanceof Error ? e.message : String(e))} }
    finally {
      busyRef.current = false
      settled()

      if (alive.current) {setBusy(false)}
    }
  }

  const wordsOf = ({ params: { payload } }: PreparedCanonicalGroupSend): Words => ({
    text: String(payload.text ?? ''),
    attachments: (payload.attachments as Attachment[] | undefined) ?? [],
    thread_id: payload.thread_id as string | undefined
  })

  // A proven-unsent intent this window did not just type goes into the composer, ahead of what is
  // there. `ifEmpty`: a draft the composer kept by itself is newer.
  const handBack = async (exact: PreparedCanonicalGroupSend, ifEmpty = false, typed?: Words) => {
    const words = wordsOf(exact)
    const draft = await host.composer.getDraft(surfaceKey)
    draftThread.current = words.thread_id

    if (!ifEmpty || !draft?.trim()) {
      await host.composer.setDraft(surfaceKey, [words.text, typed?.text, draft].filter(text => text?.trim()).join('\n\n'))
    }

    if (!ifEmpty || !files.scope.$attachments.get().length) {files.restore([...words.attachments, ...typed?.attachments ?? []])}
  }

  const finishedElsewhere = (): Delivery => {
    setPending(null)
    setSendHint(labels.sendSettledElsewhere)

    return 'elsewhere'
  }

  // `left`: the requests of this intent that still may have posted it, null when another window finished
  // with it. With none left its words may be edited; the journal keeps them until a Send replaces them.
  const settleUnsent = (exact: PreparedCanonicalGroupSend, left: null | number | undefined, hint: string): Delivery => {
    if (left === null) {return finishedElsewhere()}

    if (left === 0) {
      editing.current = exact.params.event_id
      showSend(exact.params.event_id, wordsOf(exact), { returned: true })
      setPending(null)
      setSendHint(hint)

      return 'unsent'
    }

    setPending(exact)
    setSendHint(labels.sendMaybe)

    return 'unknown'
  }

  const retireDeliveredIntent = async () => {
    if (!pendingNow.current && delivered.current) {
      await retireCanonicalGroupSend(binding, delivered.current)
      delivered.current = null
    }
  }

  const request = async (run: SendRun, exact: PreparedCanonicalGroupSend): Promise<Delivery> => {
    const { event_id: eventId } = exact.params
    // Saved before waiting; Stop can still hold this intent back.
    await peerRenewalBeforeSend(exact.binding, state, methods)

    // The room was closed first: the journal reopens it as an unconfirmed send.
    if (!alive.current) {return 'unknown'}

    if (await attemptCanonicalGroupSend(exact.binding, eventId) === null) {return finishedElsewhere()}

    // Stop came first: this request never leaves.
    if (run.stopped) {return settleUnsent(exact, await withdrawCanonicalGroupSend(exact.binding, eventId), labels.sendStopped)}

    run.posted = true

    try {
      confirmSend(await canonicalGroupRequest(exact.binding, 'groups.send', exact.params), eventId, labels.unconfirmedSend)
    } catch (error) {
      // Without the gateway's proof the request may have posted: Retry resends this exact intent, which
      // the gateway recognizes, so it is never posted twice. A proven refusal is fully explained by the
      // hint; its raw reason code (`invalid_params`) is not shown.
      run.posted = !admittedNothing(error)

      if (run.posted) {throw error}

      return settleUnsent(exact, await withdrawCanonicalGroupSend(exact.binding, eventId).catch(() => undefined), labels.sendRefused)
    }

    // A valid receipt is authoritative: a failed cleanup only defers it to this window's next Send.
    await retireCanonicalGroupSend(exact.binding, eventId).catch(error => {
      delivered.current = eventId
      console.warn('[canonical-group-send]', error)
    })
    setPending(null)
    setRestoredPending(false)

    return 'posted'
  }

  const deliver = (run: SendRun, exact: PreparedCanonicalGroupSend): Promise<Delivery> =>
    request(run, exact).catch(error => {
      setError(error instanceof Error ? error.message : String(error))

      return settleUnsent(exact, undefined, '')
    })

  // True when the composer is done with these words: they are in the room, or the journal has them.
  // False gives them back to it.
  const sendWords = async (run: SendRun, typed: Words, kept?: () => void): Promise<boolean> => {
    await retireDeliveredIntent()
    const unsettled = pendingNow.current

    // The room holds one unsettled intent at a time, this window's or another's: it goes first.
    const goesFirst = async (exact: PreparedCanonicalGroupSend) => {
      const delivery = await deliver(run, exact)

      if (delivery === 'unsent') {await handBack(exact, false, typed)}

      return delivery
    }

    if (unsettled) {
      const delivery = await goesFirst(unsettled)

      if (delivery !== 'posted') {return delivery === 'unsent'}
    }

    const replacing = editing.current
    const exact = replacing ? await replaceCanonicalGroupSend(binding, replacing, { ...typed }) : await prepareCanonicalGroupSend(binding, { ...typed })
    editing.current = null

    if (replacing) {settleSend(replacing)}

    if (!exact) {
      // Another window finished with the intent being edited: these words may already be posted.
      setSendHint(labels.sendSettledElsewhere)

      return false
    }

    if (!sameGroupPayload(exact.params.payload, typed)) {
      // Another window's message went instead: these words were written without seeing it, so the user
      // sends them again if they still hold.
      return await goesFirst(exact) === 'unsent'
    }

    kept?.()
    const delivery = await deliver(run, exact)

    if (delivery === 'posted') {draftThread.current = undefined}

    return delivery !== 'unsent'
  }

  const dispatch = (operation: (run: SendRun) => Promise<unknown>) => {
    stopIntent.current = null
    setSendHint('')
    setNotice('')
    let settle!: (mayHavePosted: boolean) => void
    const run: SendRun = { stopped: false, posted: false, settled: new Promise<boolean>(resolve => { settle = resolve }) }
    sending.current = run

    return mutate(() => operation(run).finally(() => {
      if (sending.current === run) {sending.current = null}
      settle(run.posted)
    }))
  }

  /** The composer's Send. It clears and gives back its own words; this only says whether to. */
  const send = async (words: string, options?: SubmitOptions): Promise<boolean> => {
    // No room method runs a command yet: said out loud, and the words stay in the composer.
    if (rejectGroupSlashCommand(words)) {return false}

    const text = options?.voiceTurn ? addressSpokenWords(words, state?.room?.members, state?.context) : words

    const chips = options?.attachments ?? []
    const before = stops.current
    const shown = text || chips.map(chip => chip.label).join(', ')
    const shownUntil = (done: Promise<unknown>) => void done.finally(() => setLeaving(now => now === shown ? '' : now))
    let answer!: (taken: boolean) => void
    const taken = new Promise<boolean>(resolve => { answer = resolve })
    setLeaving(shown)

    const refuse = (hint: string) => {
      setSendHint(hint)
      shownUntil(Promise.resolve())

      return false
    }

    const manifests = await files.manifests(chips)

    if ('error' in manifests) {return refuse(manifests.error)}

    while (busyRef.current) {await idle.current}

    // A Stop pressed while these words waited covers them too.
    if (!alive.current || stops.current !== before) {return refuse(labels.sendStopped)}

    const typed = { text, attachments: manifests.files, thread_id: options?.replyTo ? roomReplyThread(options.replyTo) : draftThread.current }

    // Answered once the words' fate is known; they stay in the transcript until the log is read again.
    shownUntil(dispatch(async run => { answer(await sendWords(run, typed, options?.onWordsKept)) }).finally(() => answer(false)))

    return taken
  }

  const retry = () => {
    const exact = pendingNow.current

    if (exact && !busyRef.current && !stopPending.current) {
      void dispatch(async run => { if (await deliver(run, exact) === 'unsent') {await handBack(exact)} })
    }
  }

  const requestStop = async (fresh = false) => {
    if (fresh) {stopIntent.current = null}
    const cancelId = stopIntent.current ??= randomUuid()
    const result = await canonicalGroupRequest<{ cancelled?: unknown } | undefined>(binding, 'groups.stop', { room_id: binding.roomId, cancel_id: cancelId })
    const cancelled = result?.cancelled

    if (typeof cancelled !== 'number' || !Number.isSafeInteger(cancelled) || cancelled < 0) {throw new Error(labels.pendingActionUnconfirmed)}

    if (stopIntent.current === cancelId) {stopIntent.current = null}

    return cancelled
  }

  // Stop has its own busy state: it stays available while a Send is in flight, and covers it. A
  // Send not yet sent is held back; one on the wire may post after this fence, so once it settles
  // (unless it provably posted nothing) a fresh cancel_id fences again behind it.
  const stop = async () => {
    if (stopPending.current) {return}
    stopPending.current = true
    stops.current++
    const covered = sending.current

    if (covered) {covered.stopped = true}
    setStopping(true)
    setNotice('')
    setError('')

    try {
      // A retried Stop replays its lost id, which covers only work up to that first fence.
      const replay = stopIntent.current !== null
      const first = requestStop()
      first.catch(() => undefined)
      const cancelled = covered && await covered.settled ? await first.catch(() => 0) + await requestStop(true) : await first

      // The replay stopped nothing while the room still works: that work came after its fence.
      if (replay && !cancelled && state?.driver_status?.working) {await requestStop(true)}

      if (alive.current) {
        setNotice('stopped')
        await refreshAfterChange()
      }
    } catch (e) {
      if (alive.current) {setError(e instanceof Error ? e.message : String(e))}
    } finally {
      stopPending.current = false

      if (alive.current) {setStopping(false)}
    }
  }

  const continueDiscussion = (discussionEventId: string) =>
    mutate(() => canonicalGroupRequest(binding, 'groups.continue', { room_id: binding.roomId, discussion_event_id: discussionEventId }))

  const act = (action: CanonicalPendingAction, choice?: 'once' | 'deny') =>
    mutate(() => {
      if (action.kind === 'retry') {stopIntent.current = null}

      return actCanonicalGroup(binding, action, choice).catch(error => {
        const reasons = new Map([
          ['session_busy', labels.discardStopPending],
          // Older members use the same reason as a network failure, with this detail on the wire.
          ['peer_unreachable', typeof error?.data?.detail === 'string' && error.data.detail.includes("gateway is too old to confirm this turn never started")
            ? labels.discardPeerUpdateRequired : labels.discardPeerUnreachable]
        ])

        const message = action.kind === 'discard' ? reasons.get(error?.data?.reason)
          : action.kind === 'retry' && error?.data?.reason === 'session_busy' ? labels.retryBusy : undefined

        const member = memberById.get(action.member_id)

        throw message ? new Error(message.replace('{name}', member ? canonicalMemberName(member) : action.member_id)) : error
      })
    })

  const rename = (name: string) =>
    void mutate(async () => {
      const { room } = await canonicalGroupRequest<{ room: CanonicalRoom }>(binding, 'groups.rename', { room_id: binding.roomId, event_id: randomUuid(), name })
      registerCanonicalGroup(binding, room)
      refreshGatewayGroupRooms()
    })

  // Rejects so ConfirmDialog stays open with the error; a disbanded room no longer reads back, so leave it.
  const end = async () => {
    if (!await disbandCanonicalGroup(binding, labels)) {throw new Error(labels.disbandUnconfirmed)}

    if (alive.current) {onBack?.()}
    endCanonicalGroup(binding)
    host.notify({ kind: 'success', message: labels.disbanded(state?.room.name || binding.roomName || '') })
  }

  usePeerRenewal(binding, state, methods, visible)

  const driver = state?.driver_status
  const members = useShownMembers(binding.connectionId, useSameValue(state?.room.members ?? NO_MEMBERS))
  const live = useMemo(() => withoutOfflineWaits(driver), [driver])
  const { cycle, statuses, working } = useCanonicalRoomLive(events, live, members, roomReplyThread(reply))
  const mentions = useRoomMentions(members)
  const $messages = useRoomMessages(events)
  const memberById = new Map(members.map(member => [member.member_id, member]))

  useCanonicalRoomAttention(binding, paneId, driver?.pending_actions, {
    working,
    failed: [...statuses.values()].some(status => status.kind === 'failed' || status.kind === 'unavailable'),
    needsYou: !!driver?.pending_actions?.length
  })

  const avatarFor = useCallback((name: string, size: number, member?: CanonicalRoomMember) => <RoomBotAvatar connectionId={binding.connectionId} member={member} name={name} size={size} />, [binding.connectionId])

  // Keep draft-only edits out of the transcript. Buttons call the latest committed actions.
  const historyActions = useRef({ continueDiscussion, stop })
  useLayoutEffect(() => { historyActions.current = { continueDiscussion, stop } })
  const downloads = offersGroupMethod(methods, 'groups.attachment.download')
  const maxContinues = driver?.max_continues
  const history = useMemo(() => {
    // Hover Reply: continue that message's thread, addressed to the member who wrote it.
    const replyTo = async (member: CanonicalRoomMember | undefined, text: string, thread: string | undefined, author: string) => {
      setReplyTarget(surfaceKey, roomReplyTarget(member ? canonicalMemberName(member) : author, text, thread, !!member))
      const active = members.find(candidate => candidate.member_id === member?.member_id)

      if (active) {
        const tag = `@${active.handle}`
        const draft = await host.composer.getDraft(surfaceKey) ?? ''

        if (!draft.trimStart().startsWith(tag)) {await host.composer.setDraft(surfaceKey, `${tag} ${draft}`)}
      }

      host.composer.focus(surfaceKey)
    }

    return <CanonicalGroupHistory avatarFor={avatarFor} binding={binding} disabled={!visible} downloads={downloads}
      events={events} members={members} onReply={replyTo}
      pause={{ busy, maxContinues, onContinue: id => historyActions.current.continueDiscussion(id), onStop: () => historyActions.current.stop(), stopping }} scroller={scroller} />
  }, [avatarFor, binding, busy, downloads, events, maxContinues, members, scroller, stopping, surfaceKey, visible])

  const roomWorking = working || !!sending.current || stopping
  const canStopRoom = !!driver && offersGroupSafetyMethod(methods, 'groups.stop')
  const [$needsYou] = useState(() => atom(false))
  useEffect(() => { $needsYou.set(!!driver?.pending_actions?.length) }, [$needsYou, driver])

  const roomBusy = [busy, roomWorking, driver?.pending_actions?.length].some(Boolean)
  const { memberEditor, openMembers } = useCanonicalGroupMemberEditor({
    binding, methods, onSaved: refreshAfterChange, room: state?.room, roomBusy, visible
  })

  const workspaceBusy = [roomBusy, driver?.blocked, !restored, journalError, pending, readError].some(Boolean)
  const changeWorkspace = async (cwd: string) => {
    // The menu locks while the group chat is busy; a turn that starts under an open picker is refused by the owner.
    if (!alive.current || !supportsRoomWorkspace(methods, state)) {return}

    await mutate(async () => {
      const result = await canonicalGroupRequest<{ workspace: string }>(binding, 'groups.workspace.set', {
        room_id: binding.roomId, event_id: randomUuid(), cwd
      })

      if (typeof result?.workspace !== 'string') {throw new Error(labels.pendingActionUnconfirmed)}
      if (alive.current) {setState(current => current && { ...current, workspace: result.workspace })}
    })
  }

  const { detailsOpen, toggleOverview } = useGroupOverviewBridge({
    binding,
    busy,
    changeWorkspace,
    events,
    methods,
    openMembers,
    openSettings: () => setSettingsOpen(true),
    paneId,
    refreshAfterChange,
    roomKey: canonicalGroupKey(binding, binding.roomId),
    roomWorking,
    scroller,
    settingsOpen,
    state,
    statuses,
    visible,
    workspaceBusy
  })

  return <section className="flex h-full min-h-0" data-room-surface="">
    <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col" {...chatSurfaceProps(surfaceId, surfaceKey)}>
      <CanonicalGroupHeader binding={binding} busy={busy} canDisband={offersGroupMethod(methods, 'groups.disband')} canRename={offersGroupMethod(methods, 'groups.rename')}
        canStop={canStopRoom} detailsOpen={detailsOpen} driver={driver} methods={methods} onBack={onBack}
        onChanged={() => void refreshAfterChange().catch(e => setReadError(readFailure(e)))} onDetails={toggleOverview}
        onDisband={end} onManageMembers={openMembers} onRename={rename} onReplaced={onReplaced} onStop={() => void stop()}
        room={state ? { ...state.room, members: markRoomLead(state.room.members, state.context) } : undefined} startRenameRef={startRename} statuses={statuses} stopping={stopping} working={roomWorking} />
      <CanonicalGroupNotices error={error} journalError={journalError} labels={labels}
        notice={notice ? labels[notice] : ''} onJournalReload={() => setJournalAttempt(value => value + 1)} onRefresh={() => void refresh().catch(e => setReadError(readFailure(e)))}
        readError={readError || olderError} unavailable={Boolean(state && !driver)} />
      <div className="relative min-h-0 flex-1 overflow-hidden" data-slot="composer-bounds">
      <div className="h-full overflow-y-auto overscroll-contain px-4" data-room-transcript="" ref={scroller} role="log">
        {/* Anchored to the composer like a chat thread: a short room sits at the bottom, not the top. */}
        <div className="mx-auto flex min-h-full w-full max-w-[var(--portal-conversation-column,48rem)] flex-col justify-end gap-1.5 py-5" data-room-transcript-column="">
          {history}
          {leaving && <div className="opacity-60"><RoomMessage author={labels.you} isUser text={leaving}>{leaving}</RoomMessage></div>}
          <CanonicalGroupTyping connectionId={binding.connectionId} labels={labels} members={members} statuses={statuses} />
          {(driver?.pending_actions || []).map(action => {
            const member = memberById.get(action.member_id)
            const name = member ? canonicalMemberName(member) : action.member_id

            return <CanonicalPendingCard action={action} avatar={avatarFor(member?.profile || action.member_id, 24, member)} busy={busy}
              key={`${action.kind}:${action.task_id}:${action.execution_generation}`} labels={labels} methods={methods} name={name}
              onAct={act} onDiscard={() => setDiscard({ ...action })}
              onRefresh={() => void refresh().catch(e => setReadError(readFailure(e)))} />
          })}
          {discard && <div aria-label={labels.discardUnknown} className="mx-3 grid gap-2 rounded-xl bg-(--chrome-action-hover) px-3 py-2 text-xs" role="alertdialog">
            <p>{labels.discardWarning}</p>
            <div className="flex flex-wrap justify-end gap-1.5">
              <Button onClick={() => setDiscard(null)} size="sm" variant="text">{labels.cancel}</Button>
              <Button disabled={busy} onClick={() => { const exact = discard; setDiscard(null); void act(exact) }} size="sm" variant="destructive">{labels.confirmDiscard}</Button>
            </div>
          </div>}
          <CanonicalGroupCycle cycle={cycle} driver={live} labels={labels} members={members} statuses={statuses} />
          {pending && <RoomPendingSend blocked={[busy, stopping, !driver]} labels={labels} onRetry={retry}
            restored={restoredPending} words={wordsOf(pending)} />}
          {sendHint && <p aria-live="polite" className="text-xs text-(--ui-text-secondary)">{sendHint}</p>}
          <div aria-hidden className="shrink-0" style={{ height: 'var(--thread-last-message-clearance)' }} />
        </div>
      </div>
      {files.input}
      <SurfaceChatBar
        $awaitingInput={$needsYou}
        $messages={$messages}
        atSource={mentions}
        attachments={files.scope}
        busy={roomWorking && canStopRoom && !stopping}
        disabled={!restored}
        onAttachDroppedItems={dropped => files.add(dropped.flatMap(item => item.file ?? []))}
        onAttachImageBlob={blob => files.add([blob instanceof File ? blob : new File([blob], 'pasted-image', { type: blob.type })])}
        onCancel={() => stop()}
        onPickFiles={files.pick}
        onRemoveAttachment={id => { files.scope.remove(id) }}
        onSubmit={send}
        owner={binding}
        restingPlaceholder={labels.composerPlaceholder}
        sendsWhileBusy
        sessionLoading={!driver || stopping}
        surfaceId={surfaceId}
        surfaceKey={surfaceKey}
      />
      </div>
    </div>
    {state?.room && <CanonicalGroupRoomSettingsDialog autoRouting={!!driver?.routing_modes?.includes('auto')} binding={binding} context={state.context} members={members} onClose={() => setSettingsOpen(false)} onSaved={refreshAfterChange} open={settingsOpen} />}
    {memberEditor}
  </section>
}
